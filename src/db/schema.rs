use std::collections::HashSet;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, Transaction, TransactionBehavior};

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

const SCHEMA_VERSION_V2_KEY: &str = "schema_v2_normalized";
const REPAIR_V1_KEY: &str = "repair_v1_skip_dedupe";
const REPAIR_V2_KEY: &str = "repair_v2_end_of_track_dedupe";
const REPAIR_V3_KEY: &str = "repair_v3_per_user_liked_songs";
const REPAIR_V4_KEY: &str = "repair_v4_per_user_dj";
const REPAIR_V5_KEY: &str = "repair_v5_stuck_and_pause_resume";
const REPAIR_V6_KEY: &str = "repair_v6_phantom_playlist_churn";
const REPAIR_V7_KEY: &str = "repair_v7_voice_clips_and_verdicts";
const READ_INDEXES_KEY: &str = "dashboard_read_indexes_v2";
const READ_INDEXES_V3_KEY: &str = "dashboard_read_indexes_v3";
const READ_INDEXES_V4_KEY: &str = "dashboard_read_indexes_v4";
const READ_INDEXES_V5_KEY: &str = "dashboard_read_indexes_v5";
const IMPORTED_COLUMN_KEY: &str = "listen_events_imported";

const LISTENS_VIEW_SQL: &str = "
CREATE VIEW IF NOT EXISTS listens AS
SELECT
    e.id,
    e.played_at_ms,
    e.logged_at_ms,
    u.user_uri,
    u.user_name,
    t.track_uri,
    t.track_name,
    t.artist_name,
    t.artist_uri,
    t.album_name,
    t.album_uri,
    c.context_name,
    c.context_uri,
    t.item_type,
    t.all_artists,
    t.duration_ms,
    e.popularity,
    t.explicit,
    t.track_number,
    t.disc_number,
    t.isrc,
    t.album_type,
    t.release_date,
    t.album_label,
    t.cover_url,
    c.context_type,
    c.context_owner,
    COALESCE(c.context_is_private, 0) AS context_is_private,
    c.context_image_url,
    e.is_playing_seen,
    e.ended_at_ms,
    e.listened_ms,
    e.was_skipped,
    e.inferred_repeat,
    e.imported
FROM listen_events e
JOIN users u ON u.id = e.user_id
JOIN tracks t ON t.id = e.track_id
LEFT JOIN contexts c ON c.id = e.context_id;
";

pub(super) fn configure_connection(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -32000;
        PRAGMA mmap_size = 268435456;
        ",
    )?;
    Ok(())
}

fn is_schema_completely_ready(conn: &Connection) -> bool {
    // Fast path: verify all schema migrations, repairs, read indexes, and newer tables in 1 query.
    conn.query_row(
        "
        SELECT COUNT(*) = 11 AND (
            SELECT COUNT(*) FROM sqlite_master
            WHERE type = 'table' AND name IN ('library_pages', 'mood_pictures')
        ) = 2
        FROM schema_meta
        WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
        ",
        [
            SCHEMA_VERSION_V2_KEY,
            REPAIR_V3_KEY,
            REPAIR_V4_KEY,
            REPAIR_V5_KEY,
            REPAIR_V6_KEY,
            REPAIR_V7_KEY,
            IMPORTED_COLUMN_KEY,
            READ_INDEXES_KEY,
            READ_INDEXES_V3_KEY,
            READ_INDEXES_V4_KEY,
            READ_INDEXES_V5_KEY,
        ],
        |row| row.get(0),
    )
    .unwrap_or(false)
}

fn is_schema_fully_initialized(conn: &Connection) -> bool {
    // Databases from before the library cache and DJ already have all seven flags.
    conn.query_row(
        "
        SELECT COUNT(*) = 7 AND (
            SELECT COUNT(*) FROM sqlite_master
            WHERE type = 'table' AND name IN ('library_pages', 'mood_pictures')
        ) = 2
        FROM schema_meta
        WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ",
        [
            SCHEMA_VERSION_V2_KEY,
            REPAIR_V3_KEY,
            REPAIR_V4_KEY,
            REPAIR_V5_KEY,
            REPAIR_V6_KEY,
            REPAIR_V7_KEY,
            IMPORTED_COLUMN_KEY,
        ],
        |row| row.get(0),
    )
    .unwrap_or(false)
}

fn ensure_read_indexes(conn: &Connection) -> Result<()> {
    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_meta WHERE key = ?1)",
        [READ_INDEXES_KEY],
        |row| row.get::<_, bool>(0),
    )? {
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "
            CREATE INDEX IF NOT EXISTS idx_listen_events_context_time
                ON listen_events(context_id, played_at_ms DESC) WHERE context_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_listen_events_time_id
                ON listen_events(played_at_ms DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_listen_events_user_time_id
                ON listen_events(user_id, played_at_ms DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_listen_events_skipped_time
                ON listen_events(played_at_ms DESC) WHERE was_skipped = 1;
            CREATE INDEX IF NOT EXISTS idx_listen_events_user_nonskipped
                ON listen_events(user_id) WHERE COALESCE(was_skipped, 0) = 0;
            CREATE INDEX IF NOT EXISTS idx_public_playlists_uri
                ON friend_public_playlists(playlist_uri);
            CREATE INDEX IF NOT EXISTS idx_public_playlists_uri_nocase
                ON friend_public_playlists(playlist_uri COLLATE NOCASE);
            CREATE INDEX IF NOT EXISTS idx_tracks_artist_name
                ON tracks(artist_name);
            CREATE INDEX IF NOT EXISTS idx_tracks_album_uri
                ON tracks(album_uri) WHERE album_uri IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_contexts_uri_nocase
                ON contexts(context_uri COLLATE NOCASE);
            CREATE INDEX IF NOT EXISTS idx_sessions_user_nocase_time
                ON presence_sessions(user_uri COLLATE NOCASE, started_at_ms DESC);
            ",
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?1, '1')",
            [READ_INDEXES_KEY],
        )?;
        tx.commit()?;
    }

    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_meta WHERE key = ?1)",
        [READ_INDEXES_V3_KEY],
        |row| row.get::<_, bool>(0),
    )? {
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "
            CREATE INDEX IF NOT EXISTS idx_listen_events_context_user_track_time
                ON listen_events(context_id, user_id, played_at_ms DESC, track_id, was_skipped)
                WHERE context_id IS NOT NULL;
            ",
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?1, '1')",
            [READ_INDEXES_V3_KEY],
        )?;
        tx.commit()?;
    }

    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_meta WHERE key = ?1)",
        [READ_INDEXES_V4_KEY],
        |row| row.get::<_, bool>(0),
    )? {
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "
            CREATE INDEX IF NOT EXISTS idx_listen_events_user_track_nonskipped_time
                ON listen_events(user_id, track_id, played_at_ms, imported, id)
                WHERE COALESCE(was_skipped, 0) = 0;
            ",
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?1, '1')",
            [READ_INDEXES_V4_KEY],
        )?;
        tx.commit()?;
    }

    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_meta WHERE key = ?1)",
        [READ_INDEXES_V5_KEY],
        |row| row.get::<_, bool>(0),
    )? {
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "
            CREATE INDEX IF NOT EXISTS idx_listen_events_repeats_time
                ON listen_events(played_at_ms DESC, id DESC) WHERE inferred_repeat = 1;
            CREATE INDEX IF NOT EXISTS idx_listen_events_completed_time
                ON listen_events(played_at_ms DESC, id DESC)
                WHERE COALESCE(was_skipped, 0) = 0
                  AND NOT (COALESCE(imported, 0) = 1 AND was_skipped IS NULL);
            CREATE INDEX IF NOT EXISTS idx_friend_profiles_uri_nocase
                ON friend_profiles(user_uri COLLATE NOCASE);
            CREATE INDEX IF NOT EXISTS idx_listen_events_track_nonskipped_user_time
                ON listen_events(track_id, user_id, played_at_ms DESC)
                WHERE COALESCE(was_skipped, 0) = 0;
            DROP INDEX IF EXISTS idx_listen_events_user_time;
            DROP INDEX IF EXISTS idx_listen_events_time;
            DROP INDEX IF EXISTS idx_listen_events_context;
            DROP INDEX IF EXISTS idx_public_playlists_user;
            ",
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?1, '1')",
            [READ_INDEXES_V5_KEY],
        )?;
        tx.commit()?;
    }

    Ok(())
}

pub(super) fn initialize_schema(conn: &Connection) -> Result<()> {
    configure_connection(conn)?;

    if is_schema_completely_ready(conn) {
        return Ok(());
    }

    if is_schema_fully_initialized(conn) {
        return ensure_read_indexes(conn);
    }

    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_uri TEXT NOT NULL UNIQUE,
            user_name TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tracks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            track_uri TEXT NOT NULL UNIQUE,
            track_name TEXT NOT NULL,
            artist_name TEXT NOT NULL,
            artist_uri TEXT,
            album_name TEXT,
            album_uri TEXT,
            item_type TEXT NOT NULL DEFAULT 'track',
            all_artists TEXT,
            duration_ms INTEGER,
            explicit INTEGER,
            track_number INTEGER,
            disc_number INTEGER,
            isrc TEXT,
            album_type TEXT,
            release_date TEXT,
            album_label TEXT,
            cover_url TEXT
        );

        CREATE TABLE IF NOT EXISTS contexts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            context_key TEXT NOT NULL UNIQUE,
            context_uri TEXT,
            context_name TEXT,
            context_type TEXT,
            context_owner TEXT,
            context_is_private INTEGER NOT NULL DEFAULT 0,
            context_image_url TEXT
        );

        CREATE TABLE IF NOT EXISTS listen_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            played_at_ms INTEGER NOT NULL,
            logged_at_ms INTEGER NOT NULL,
            user_id INTEGER NOT NULL REFERENCES users(id),
            track_id INTEGER NOT NULL REFERENCES tracks(id),
            context_id INTEGER REFERENCES contexts(id),
            popularity INTEGER,
            is_playing_seen INTEGER NOT NULL DEFAULT 0,
            ended_at_ms INTEGER,
            listened_ms INTEGER,
            was_skipped INTEGER,
            inferred_repeat INTEGER NOT NULL DEFAULT 0,
            imported INTEGER NOT NULL DEFAULT 0,
            UNIQUE(user_id, track_id, played_at_ms)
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

        CREATE TABLE IF NOT EXISTS library_pages (
            account TEXT NOT NULL,
            uri TEXT NOT NULL,
            value TEXT NOT NULL,
            saved_at_ms INTEGER NOT NULL,
            PRIMARY KEY (account, uri)
        );

        CREATE TABLE IF NOT EXISTS mood_pictures (
            account TEXT NOT NULL,
            mood TEXT NOT NULL,
            id TEXT NOT NULL,
            jpeg BLOB NOT NULL,
            PRIMARY KEY (account, mood)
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

    add_imported_column(conn)?;
    let migrated_legacy = migrate_legacy_listens_if_needed(conn)?;
    migrate_friend_public_playlists_table(conn)?;

    conn.execute_batch(LISTENS_VIEW_SQL)?;

    conn.execute_batch(
        "
        CREATE INDEX IF NOT EXISTS idx_tracks_artist_uri
            ON tracks(artist_uri);
        CREATE INDEX IF NOT EXISTS idx_contexts_uri_type
            ON contexts(context_uri, context_type);
        CREATE INDEX IF NOT EXISTS idx_listen_events_track
            ON listen_events(track_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_user
            ON presence_sessions(user_uri, started_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_profile_events_time
            ON profile_events(detected_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_social_edges_owner
            ON user_social_edges(owner_uri, relation_type, status);
        CREATE INDEX IF NOT EXISTS idx_social_edges_target
            ON user_social_edges(target_uri, relation_type, status);
        ",
    )?;

    ensure_read_indexes(conn)?;
    run_one_time_repairs(conn)?;

    conn.execute(
        "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
        [SCHEMA_VERSION_V2_KEY],
    )?;

    if migrated_legacy {
        // Reclaim space freed by dropping the legacy denormalized `listens` table and its indexes.
        let _ = conn.execute_batch("VACUUM; PRAGMA optimize;");
    }

    Ok(())
}

/// Adds `listen_events.imported`, which marks plays taken over from the account's Spotify
/// history, and puts it into the `listens` view.
fn add_imported_column(conn: &Connection) -> Result<()> {
    // The dashboard and the background service may both be the first to open the updated
    // database, so whoever comes second has to wait here and find the column in place.
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('listen_events') WHERE name = 'imported')",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        tx.execute_batch(
            "ALTER TABLE listen_events ADD COLUMN imported INTEGER NOT NULL DEFAULT 0",
        )
        .context("Failed to add the listen_events column `imported`")?;
    }
    // In databases from before the normalized schema `listens` is still a table.
    let has_view: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name = 'listens' AND type = 'view')",
        [],
        |row| row.get(0),
    )?;
    if has_view {
        tx.execute_batch("DROP VIEW listens;")?;
        tx.execute_batch(LISTENS_VIEW_SQL)?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
        [IMPORTED_COLUMN_KEY],
    )?;
    tx.commit()?;
    Ok(())
}

/// Migrates a legacy denormalized `listens` table (if present) into the normalized
/// `users`, `tracks`, `contexts`, and `listen_events` tables, then drops the legacy table
/// and creates the compatibility `listens` view. Returns `true` if a migration occurred.
fn migrate_legacy_listens_if_needed(conn: &Connection) -> Result<bool> {
    let listens_kind: Option<String> = conn
        .query_row(
            "SELECT type FROM sqlite_master WHERE name = 'listens' LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok();

    if listens_kind.as_deref() != Some("table") {
        return Ok(false);
    }

    // Ensure ancient legacy `listens` tables have all expected columns before reading them.
    migrate_legacy_listens_columns(conn)?;

    let legacy_count: i64 =
        conn.query_row("SELECT COUNT(*) FROM listens", [], |row| row.get(0))?;

    let tx = conn.unchecked_transaction()?;

    tx.execute_batch(
        "
        INSERT INTO users (user_uri, user_name)
        SELECT user_uri, user_name
        FROM listens
        WHERE 1=1
        ORDER BY played_at_ms ASC, id ASC
        ON CONFLICT(user_uri) DO UPDATE SET
            user_name = CASE WHEN excluded.user_name != '' THEN excluded.user_name ELSE users.user_name END;

        INSERT INTO tracks (
            track_uri, track_name, artist_name, artist_uri,
            album_name, album_uri, item_type, all_artists,
            duration_ms, explicit, track_number, disc_number,
            isrc, album_type, release_date, album_label, cover_url
        )
        SELECT
            track_uri, track_name, artist_name, artist_uri,
            album_name, album_uri, item_type, all_artists,
            duration_ms, explicit, track_number, disc_number,
            isrc, album_type, release_date, album_label, cover_url
        FROM listens
        WHERE 1=1
        ORDER BY played_at_ms ASC, id ASC
        ON CONFLICT(track_uri) DO UPDATE SET
            track_name = COALESCE(NULLIF(excluded.track_name, ''), tracks.track_name),
            artist_name = COALESCE(NULLIF(excluded.artist_name, ''), tracks.artist_name),
            artist_uri = COALESCE(NULLIF(excluded.artist_uri, ''), tracks.artist_uri),
            album_name = COALESCE(NULLIF(excluded.album_name, ''), tracks.album_name),
            album_uri = COALESCE(NULLIF(excluded.album_uri, ''), tracks.album_uri),
            item_type = COALESCE(NULLIF(excluded.item_type, ''), tracks.item_type),
            all_artists = COALESCE(NULLIF(excluded.all_artists, ''), tracks.all_artists),
            duration_ms = COALESCE(excluded.duration_ms, tracks.duration_ms),
            explicit = COALESCE(excluded.explicit, tracks.explicit),
            track_number = COALESCE(excluded.track_number, tracks.track_number),
            disc_number = COALESCE(excluded.disc_number, tracks.disc_number),
            isrc = COALESCE(NULLIF(excluded.isrc, ''), tracks.isrc),
            album_type = COALESCE(NULLIF(excluded.album_type, ''), tracks.album_type),
            release_date = COALESCE(NULLIF(excluded.release_date, ''), tracks.release_date),
            album_label = COALESCE(NULLIF(excluded.album_label, ''), tracks.album_label),
            cover_url = COALESCE(NULLIF(excluded.cover_url, ''), tracks.cover_url);

        INSERT INTO contexts (
            context_key, context_uri, context_name, context_type,
            context_owner, context_is_private, context_image_url
        )
        SELECT
            CASE
                WHEN NULLIF(TRIM(context_uri), '') IS NOT NULL THEN context_uri
                WHEN NULLIF(TRIM(context_name), '') IS NOT NULL THEN 'name:' || context_name
                WHEN NULLIF(TRIM(context_type), '') IS NOT NULL THEN 'type:' || context_type
            END AS ctx_key,
            NULLIF(context_uri, ''),
            NULLIF(context_name, ''),
            NULLIF(context_type, ''),
            NULLIF(context_owner, ''),
            context_is_private,
            NULLIF(context_image_url, '')
        FROM listens
        WHERE NULLIF(TRIM(context_uri), '') IS NOT NULL
           OR NULLIF(TRIM(context_name), '') IS NOT NULL
           OR NULLIF(TRIM(context_type), '') IS NOT NULL
        ORDER BY played_at_ms ASC, id ASC
        ON CONFLICT(context_key) DO UPDATE SET
            context_uri = COALESCE(NULLIF(excluded.context_uri, ''), contexts.context_uri),
            context_name = COALESCE(NULLIF(excluded.context_name, ''), contexts.context_name),
            context_type = COALESCE(NULLIF(excluded.context_type, ''), contexts.context_type),
            context_owner = COALESCE(NULLIF(excluded.context_owner, ''), contexts.context_owner),
            context_is_private = CASE
                WHEN excluded.context_is_private = 1 THEN 1
                ELSE contexts.context_is_private
            END,
            context_image_url = COALESCE(NULLIF(excluded.context_image_url, ''), contexts.context_image_url);

        INSERT OR IGNORE INTO listen_events (
            id, played_at_ms, logged_at_ms, user_id, track_id, context_id,
            popularity, is_playing_seen, ended_at_ms, listened_ms, was_skipped, inferred_repeat
        )
        SELECT
            l.id,
            l.played_at_ms,
            l.logged_at_ms,
            u.id,
            t.id,
            c.id,
            l.popularity,
            l.is_playing_seen,
            l.ended_at_ms,
            l.listened_ms,
            l.was_skipped,
            l.inferred_repeat
        FROM listens l
        JOIN users u ON u.user_uri = l.user_uri
        JOIN tracks t ON t.track_uri = l.track_uri
        LEFT JOIN contexts c ON c.context_key = CASE
            WHEN NULLIF(TRIM(l.context_uri), '') IS NOT NULL THEN l.context_uri
            WHEN NULLIF(TRIM(l.context_name), '') IS NOT NULL THEN 'name:' || l.context_name
            WHEN NULLIF(TRIM(l.context_type), '') IS NOT NULL THEN 'type:' || l.context_type
            ELSE NULL
        END;
        ",
    )
    .context("Failed to migrate legacy `listens` table into normalized tables")?;

    let migrated_count: i64 =
        tx.query_row("SELECT COUNT(*) FROM listen_events", [], |row| row.get(0))?;
    if migrated_count < legacy_count {
        bail!(
            "Legacy listens migration count mismatch: expected {legacy_count}, migrated {migrated_count}"
        );
    }

    tx.execute_batch("DROP TABLE listens;")?;
    tx.execute_batch(LISTENS_VIEW_SQL)?;
    tx.commit()?;

    Ok(true)
}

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

    let v7_done: bool = conn
        .query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1 LIMIT 1",
            [REPAIR_V7_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !v7_done {
        super::listens::repair_voice_clips_and_verdicts_conn(conn)?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?1, '1')",
            [REPAIR_V7_KEY],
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

fn migrate_legacy_listens_columns(conn: &Connection) -> Result<()> {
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
