//! One slot per bside: its latest state and nothing before that.
//!
//! A slot belongs to whoever holds its write secret. The public badge id is derived from the
//! secret, which gives the owner the same card address back after the slot was deleted, and nobody
//! else a way to take it over.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use oauth2::CsrfToken;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::web::guard::constant_time_eq;

use super::wire::{NowPlaying, StateUpdate, Stats};

const SECRET_PREFIX: &str = "bsr_";
/// 32 random bytes in base64url.
const SECRET_CHARS: usize = 43;
const BADGE_ID_LEN: usize = 12;
/// 32 characters that are hard to mix up.
const BADGE_ALPHABET: &[u8; 32] = b"abcdefghijkmnpqrstuvwxyz23456789";

pub const MIN_UPDATE_INTERVAL: Duration = Duration::from_secs(10);
const HOUR_MS: i64 = 60 * 60 * 1_000;
/// A slot without news for this long is deleted.
const KEEP_MS: i64 = 30 * 24 * HOUR_MS;
/// A slot that was registered and never used is deleted sooner, so nobody can fill the relay up
/// for a month with empty ones.
const KEEP_UNUSED_MS: i64 = HOUR_MS;

pub fn default_db_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("bside")
        .join("relay.db")
}

pub fn random_key() -> [u8; 32] {
    let random = CsrfToken::new_random_len(32);
    Sha256::digest(random.secret()).into()
}

pub fn is_badge_id(text: &str) -> bool {
    text.len() == BADGE_ID_LEN && text.bytes().all(|b| BADGE_ALPHABET.contains(&b))
}

/// Gives its owner write access to a slot. Has no `Debug`, so it cannot end up in a log.
#[derive(Clone)]
pub struct WriteSecret(String);

impl WriteSecret {
    fn generate() -> Self {
        let random = CsrfToken::new_random_len(32);
        Self(format!("{SECRET_PREFIX}{}", random.secret()))
    }

    pub fn parse(text: &str) -> Option<Self> {
        let random = text.strip_prefix(SECRET_PREFIX)?;
        let valid = random.len() == SECRET_CHARS
            && random
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        valid.then(|| Self(text.to_string()))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    fn digest(&self, purpose: &str) -> [u8; 32] {
        Sha256::new()
            .chain_update(purpose)
            .chain_update(&self.0)
            .finalize()
            .into()
    }

    fn hash(&self) -> [u8; 32] {
        self.digest("bside relay secret\n")
    }

    pub fn badge_id(&self) -> String {
        self.digest("bside relay badge\n")[..BADGE_ID_LEN]
            .iter()
            .map(|byte| char::from(BADGE_ALPHABET[usize::from(byte & 31)]))
            .collect()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// No slot for this secret: never registered, expired or deleted.
    Unknown,
    Blocked,
    TooSoon(Duration),
    Full,
}

/// What a card is drawn from.
#[derive(Debug, Default)]
pub struct Slot {
    pub now: Option<NowPlaying>,
    pub now_received_ms: i64,
    pub stats: Option<Stats>,
}

pub struct Store {
    conn: Mutex<Connection>,
    max_slots: usize,
}

impl Store {
    pub fn open(path: &Path, max_slots: usize) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Failed to create directory {}", parent.display()))?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("Failed to open relay database at {}", path.display()))?;
        let is_archive: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name = 'listen_events')",
            [],
            |row| row.get(0),
        )?;
        if is_archive {
            bail!(
                "{} is a listening archive. The relay needs a file of its own.",
                path.display()
            );
        }
        // `secure_delete` overwrites replaced states instead of leaving them in free pages.
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS card_slots (
                 badge_id TEXT PRIMARY KEY,
                 secret_hash BLOB NOT NULL,
                 registered_ms INTEGER NOT NULL,
                 updated_ms INTEGER,
                 now_json TEXT,
                 now_received_ms INTEGER,
                 stats_json TEXT,
                 blocked INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS party_key (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 key BLOB NOT NULL
             );",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
            max_slots,
        })
    }

    /// Signs the keys of party rooms, so hosts get their rooms back after a restart. The parties
    /// themselves are never stored.
    pub fn party_key(&self) -> Result<[u8; 32]> {
        let fresh = random_key();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO party_key (id, key) VALUES (1, ?1)",
            [fresh],
        )?;
        Ok(
            conn.query_row("SELECT key FROM party_key WHERE id = 1", [], |row| {
                row.get(0)
            })?,
        )
    }

    /// Whether the secret's slot exists.
    pub fn check(&self, secret: &WriteSecret) -> Result<Result<(), Refused>> {
        Ok(find(&self.conn.lock().unwrap(), secret)?.map(|_| ()))
    }

    /// Creates the slot of `former`, or a new one.
    pub fn register(
        &self,
        former: Option<WriteSecret>,
        now_ms: i64,
    ) -> Result<Result<WriteSecret, Refused>> {
        let conn = self.conn.lock().unwrap();
        let count = || -> Result<usize> {
            Ok(conn.query_row("SELECT COUNT(*) FROM card_slots", [], |row| row.get(0))?)
        };
        if count()? >= self.max_slots {
            delete_expired(&conn, now_ms)?;
            if count()? >= self.max_slots {
                return Ok(Err(Refused::Full));
            }
        }
        let secret = former.unwrap_or_else(WriteSecret::generate);
        let created = conn.execute(
            "INSERT INTO card_slots (badge_id, secret_hash, registered_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT DO NOTHING",
            params![secret.badge_id(), secret.hash(), now_ms],
        )?;
        Ok(if created == 1 {
            Ok(secret)
        } else {
            find(&conn, &secret)?.map(|_| secret)
        })
    }

    pub fn update(
        &self,
        secret: &WriteSecret,
        update: &StateUpdate,
        now_ms: i64,
    ) -> Result<Result<(), Refused>> {
        let conn = self.conn.lock().unwrap();
        let updated_ms = match find(&conn, secret)? {
            Ok(updated_ms) => updated_ms,
            Err(refused) => return Ok(Err(refused)),
        };
        let interval_ms = MIN_UPDATE_INTERVAL.as_millis() as i64;
        let wait_ms = updated_ms.map_or(0, |last| last + interval_ms - now_ms);
        // A clock that was set back must not lock the slot.
        if (1..=interval_ms).contains(&wait_ms) {
            return Ok(Err(Refused::TooSoon(Duration::from_millis(wait_ms as u64))));
        }

        let badge_id = secret.badge_id();
        let tx = conn.unchecked_transaction()?;
        if let Some(now) = &update.now {
            let json = now.as_ref().map(serde_json::to_string).transpose()?;
            tx.execute(
                "UPDATE card_slots SET now_json = ?2, now_received_ms = ?3 WHERE badge_id = ?1",
                params![badge_id, json, now_ms],
            )?;
        }
        if let Some(stats) = &update.stats {
            let json = stats.as_ref().map(serde_json::to_string).transpose()?;
            tx.execute(
                "UPDATE card_slots SET stats_json = ?2 WHERE badge_id = ?1",
                params![badge_id, json],
            )?;
        }
        tx.execute(
            "UPDATE card_slots SET updated_ms = ?2 WHERE badge_id = ?1",
            params![badge_id, now_ms],
        )?;
        tx.commit()?;
        Ok(Ok(()))
    }

    /// Deletes the slot now, from the write-ahead log too.
    pub fn delete(&self, secret: &WriteSecret) -> Result<Result<(), Refused>> {
        let conn = self.conn.lock().unwrap();
        if let Err(refused) = find(&conn, secret)? {
            return Ok(Err(refused));
        }
        conn.execute(
            "DELETE FROM card_slots WHERE badge_id = ?1",
            [secret.badge_id()],
        )?;
        truncate_log(&conn)?;
        Ok(Ok(()))
    }

    /// The state behind a card address. Blocked and expired slots look like missing ones.
    pub fn slot(&self, badge_id: &str, now_ms: i64) -> Result<Option<Slot>> {
        let row = self
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT now_json, now_received_ms, stats_json FROM card_slots
                 WHERE badge_id = ?1 AND blocked = 0 AND updated_ms > ?2",
                params![badge_id, now_ms - KEEP_MS],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        // A state written by another version may not parse; the next update replaces it.
        Ok(row.map(|(now, now_received_ms, stats)| Slot {
            now: now.and_then(|json| serde_json::from_str(&json).ok()),
            now_received_ms: now_received_ms.unwrap_or(0),
            stats: stats.and_then(|json| serde_json::from_str(&json).ok()),
        }))
    }

    /// Blocks a slot and wipes its state. The row stays, so the owner cannot register it again.
    /// Returns whether there is such a slot.
    pub fn set_blocked(&self, badge_id: &str, blocked: bool) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE card_slots
             SET blocked = ?2, now_json = NULL, now_received_ms = NULL, stats_json = NULL
             WHERE badge_id = ?1",
            params![badge_id, blocked],
        )?;
        Ok(changed == 1)
    }

    pub fn delete_expired(&self, now_ms: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        delete_expired(&conn, now_ms)?;
        truncate_log(&conn)
    }
}

/// When the secret's slot was last updated.
fn find(conn: &Connection, secret: &WriteSecret) -> Result<Result<Option<i64>, Refused>> {
    let row = conn
        .query_row(
            "SELECT secret_hash, blocked, updated_ms FROM card_slots WHERE badge_id = ?1",
            [secret.badge_id()],
            |row| {
                Ok((
                    row.get::<_, Vec<u8>>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                ))
            },
        )
        .optional()?;
    Ok(match row {
        Some((hash, blocked, updated_ms)) if constant_time_eq(&hash, &secret.hash()) => {
            if blocked {
                Err(Refused::Blocked)
            } else {
                Ok(updated_ms)
            }
        }
        _ => Err(Refused::Unknown),
    })
}

fn delete_expired(conn: &Connection, now_ms: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM card_slots WHERE blocked = 0
         AND (updated_ms <= ?1 OR (updated_ms IS NULL AND registered_ms <= ?2))",
        params![now_ms - KEEP_MS, now_ms - KEEP_UNUSED_MS],
    )?;
    Ok(())
}

fn truncate_log(conn: &Connection) -> Result<()> {
    // Reports "busy" instead of failing while `bside relay block` has the file open.
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    Ok(())
}
