use std::collections::HashSet;

use anyhow::{Context, Result};
use rusqlite::Connection;

pub(super) const LISTENS_MIGRATIONS: &[(&str, &str)] = &[
    ("item_type", "TEXT NOT NULL DEFAULT 'track'"),
    ("all_artists", "TEXT"),
    ("duration_ms", "INTEGER"),
    ("popularity", "INTEGER"),
    ("explicit", "INTEGER"),
    ("track_number", "INTEGER"),
    ("disc_number", "INTEGER"),
    ("isrc", "TEXT"),
    ("album_type", "TEXT"),
    ("release_date", "TEXT"),
    ("album_label", "TEXT"),
    ("cover_url", "TEXT"),
    ("context_type", "TEXT"),
    ("context_owner", "TEXT"),
    ("context_is_private", "INTEGER NOT NULL DEFAULT 0"),
    ("context_image_url", "TEXT"),
    ("is_playing_seen", "INTEGER NOT NULL DEFAULT 0"),
    ("ended_at_ms", "INTEGER"),
    ("listened_ms", "INTEGER"),
    ("was_skipped", "INTEGER"),
    ("inferred_repeat", "INTEGER NOT NULL DEFAULT 0"),
];

pub(super) fn initialize_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS listens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            played_at_ms INTEGER NOT NULL,
            logged_at_ms INTEGER NOT NULL,
            user_uri TEXT NOT NULL,
            user_name TEXT NOT NULL,
            track_uri TEXT NOT NULL,
            track_name TEXT NOT NULL,
            artist_name TEXT NOT NULL,
            artist_uri TEXT,
            album_name TEXT,
            album_uri TEXT,
            context_name TEXT,
            context_uri TEXT,
            item_type TEXT NOT NULL DEFAULT 'track',
            all_artists TEXT,
            duration_ms INTEGER,
            popularity INTEGER,
            explicit INTEGER,
            track_number INTEGER,
            disc_number INTEGER,
            isrc TEXT,
            album_type TEXT,
            release_date TEXT,
            album_label TEXT,
            cover_url TEXT,
            context_type TEXT,
            context_owner TEXT,
            context_is_private INTEGER NOT NULL DEFAULT 0,
            context_image_url TEXT,
            is_playing_seen INTEGER NOT NULL DEFAULT 0,
            ended_at_ms INTEGER,
            listened_ms INTEGER,
            was_skipped INTEGER,
            inferred_repeat INTEGER NOT NULL DEFAULT 0,
            UNIQUE(user_uri, track_uri, played_at_ms)
        );

        CREATE TABLE IF NOT EXISTS presence_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_uri TEXT NOT NULL,
            user_name TEXT NOT NULL,
            started_at_ms INTEGER NOT NULL,
            last_seen_ms INTEGER NOT NULL,
            ended_at_ms INTEGER,
            tracks_played INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS friend_profiles (
            user_uri TEXT PRIMARY KEY,
            user_name TEXT NOT NULL,
            image_url TEXT,
            color INTEGER,
            followers_count INTEGER,
            following_count INTEGER,
            recently_played_artists_json TEXT,
            first_seen_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS friend_public_playlists (
            user_uri TEXT NOT NULL,
            playlist_uri TEXT NOT NULL,
            name TEXT NOT NULL,
            owner_name TEXT,
            owner_uri TEXT,
            followers_count INTEGER,
            image_url TEXT,
            first_seen_ms INTEGER NOT NULL,
            last_seen_ms INTEGER NOT NULL,
            missed_polls INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_uri, playlist_uri)
        );

        CREATE TABLE IF NOT EXISTS profile_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            detected_at_ms INTEGER NOT NULL,
            user_uri TEXT NOT NULL,
            user_name TEXT NOT NULL,
            event_type TEXT NOT NULL,
            summary TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS schema_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_social_edges (
            owner_uri TEXT NOT NULL,
            relation_type TEXT NOT NULL,
            target_uri TEXT NOT NULL,
            target_name TEXT NOT NULL,
            target_image_url TEXT,
            target_type TEXT NOT NULL DEFAULT 'user',
            status TEXT NOT NULL DEFAULT 'active',
            first_seen_ms INTEGER NOT NULL,
            last_seen_ms INTEGER NOT NULL,
            removed_at_ms INTEGER,
            missed_polls INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (owner_uri, relation_type, target_uri)
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS own_liked_tracks (
            track_uri TEXT PRIMARY KEY,
            synced_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS artist_genres (
            artist_uri TEXT PRIMARY KEY,
            artist_name TEXT,
            genres_json TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'ok',
            fetched_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_social_sync_state (
            owner_uri TEXT NOT NULL,
            relation_type TEXT NOT NULL,
            initial_sync_ms INTEGER NOT NULL,
            last_sync_ms INTEGER NOT NULL,
            sync_count INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (owner_uri, relation_type)
        );
        ",
    )?;

    migrate_listens_table(conn)?;
    migrate_friend_public_playlists_table(conn)?;

    conn.execute_batch(
        "
        CREATE INDEX IF NOT EXISTS idx_listens_user_time
            ON listens(user_uri, played_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_listens_time
            ON listens(played_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_listens_context
            ON listens(context_uri, context_type);
        CREATE INDEX IF NOT EXISTS idx_listens_track
            ON listens(track_uri);
        CREATE INDEX IF NOT EXISTS idx_listens_artist
            ON listens(artist_uri);
        CREATE INDEX IF NOT EXISTS idx_sessions_user
            ON presence_sessions(user_uri, started_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_public_playlists_user
            ON friend_public_playlists(user_uri);
        CREATE INDEX IF NOT EXISTS idx_profile_events_time
            ON profile_events(detected_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_social_edges_owner
            ON user_social_edges(owner_uri, relation_type, status);
        CREATE INDEX IF NOT EXISTS idx_social_edges_target
            ON user_social_edges(target_uri, relation_type, status);
        ",
    )?;

    run_one_time_repairs(conn)?;

    Ok(())
}

const REPAIR_V1_KEY: &str = "repair_v1_skip_dedupe";
const REPAIR_V2_KEY: &str = "repair_v2_end_of_track_dedupe";
const REPAIR_V3_KEY: &str = "repair_v3_per_user_liked_songs";
const REPAIR_V4_KEY: &str = "repair_v4_per_user_dj";
const REPAIR_V5_KEY: &str = "repair_v5_stuck_and_pause_resume";
const REPAIR_V6_KEY: &str = "repair_v6_phantom_playlist_churn";

fn run_one_time_repairs(conn: &Connection) -> Result<()> {
    let v5_done: bool = conn
        .query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1 LIMIT 1",
            [REPAIR_V5_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !v5_done {
        super::listens::repair_duplicate_listens_and_skips_conn(conn)?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V1_KEY],
        )?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V2_KEY],
        )?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V5_KEY],
        )?;
    }

    let v3_done: bool = conn
        .query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1 LIMIT 1",
            [REPAIR_V3_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !v3_done {
        super::listens::repair_per_user_liked_songs_conn(conn)?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V3_KEY],
        )?;
    }

    let v4_done: bool = conn
        .query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1 LIMIT 1",
            [REPAIR_V4_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !v4_done {
        super::listens::repair_per_user_dj_conn(conn)?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V4_KEY],
        )?;
    }

    let v6_done: bool = conn
        .query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1 LIMIT 1",
            [REPAIR_V6_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !v6_done {
        super::profiles::repair_v6_phantom_playlist_churn(conn)?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V6_KEY],
        )?;
    }

    Ok(())
}

fn migrate_friend_public_playlists_table(conn: &Connection) -> Result<()> {
    let mut existing_cols: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(friend_public_playlists)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col in rows {
            existing_cols.insert(col?);
        }
    }

    if !existing_cols.contains("missed_polls") {
        conn.execute(
            "ALTER TABLE friend_public_playlists ADD COLUMN missed_polls INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .context("Failed to migrate friend_public_playlists column `missed_polls`")?;
    }

    Ok(())
}

fn migrate_listens_table(conn: &Connection) -> Result<()> {
    let mut existing_cols: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(listens)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col in rows {
            existing_cols.insert(col?);
        }
    }

    for (col_name, col_def) in LISTENS_MIGRATIONS {
        if !existing_cols.contains(*col_name) {
            let sql = format!("ALTER TABLE listens ADD COLUMN {col_name} {col_def}");
            conn.execute(&sql, [])
                .with_context(|| format!("Failed to migrate listens column `{col_name}`"))?;
        }
    }

    Ok(())
}
