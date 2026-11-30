//! Background worker that keeps the `artist_genres` cache filled for logged artists.
//!
//! The worker opens its own short-lived Spotify session only when there is work, so it never
//! competes with the live feed connection, and backs off hard on rate limits or when the Web
//! API refuses artist lookups.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Result;
use chrono::Utc;
use librespot_core::session::Session;
use tokio::sync::watch;

use crate::db::Database;
use crate::spotify::{
    ARTIST_BATCH_LIMIT, GenreFetchErrorKind, connect_cached, fetch_artist_genres, open_cache,
};

/// Artists resolved per cycle (a few batched requests).
const ARTISTS_PER_CYCLE: usize = ARTIST_BATCH_LIMIT * 4;
const STARTUP_DELAY: Duration = Duration::from_secs(45);
const BACKFILL_PAUSE: Duration = Duration::from_secs(20);
const IDLE_INTERVAL: Duration = Duration::from_secs(15 * 60);
const RATE_LIMIT_BACKOFF: Duration = Duration::from_secs(30 * 60);
const UNAVAILABLE_BACKOFF: Duration = Duration::from_secs(6 * 60 * 60);
const ERROR_BACKOFF: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Default, Clone)]
pub struct GenreSyncReport {
    pub requested: usize,
    pub tagged: usize,
    pub untagged: usize,
    pub missing: usize,
    /// More artists were pending than one cycle handles.
    pub more_pending: bool,
    pub error: Option<(GenreFetchErrorKind, String)>,
}

async fn load_pending(db_path: &Path, limit: usize) -> Result<Vec<String>> {
    let db_path = db_path.to_path_buf();
    tokio::task::spawn_blocking(move || -> Result<Vec<String>> {
        let db = Database::open(&db_path)?;
        let pending = db.pending_genre_artists(Utc::now().timestamp_millis(), limit)?;
        Ok(pending.into_iter().map(|p| p.artist_uri).collect())
    })
    .await?
}

/// Fetches and stores genres for up to `max_artists` pending artists using `session`.
pub async fn sync_genres_once(
    session: &Session,
    db_path: &Path,
    max_artists: usize,
) -> Result<GenreSyncReport> {
    let pending = load_pending(db_path, max_artists).await?;
    let mut report = GenreSyncReport {
        requested: pending.len(),
        more_pending: max_artists > 0 && pending.len() >= max_artists,
        ..Default::default()
    };
    if pending.is_empty() {
        return Ok(report);
    }

    let (result, error) = fetch_artist_genres(session, &pending).await;
    report.tagged = result.found.iter().filter(|a| !a.genres.is_empty()).count();
    report.untagged = result.found.len() - report.tagged;
    report.missing = result.missing.len();
    report.error = error.map(|e| (e.kind, e.message));

    if !result.found.is_empty() || !result.missing.is_empty() {
        let db_path = db_path.to_path_buf();
        tokio::task::spawn_blocking(move || -> Result<()> {
            let db = Database::open(&db_path)?;
            db.store_artist_genres(
                &result.found,
                &result.missing,
                Utc::now().timestamp_millis(),
            )
        })
        .await??;
    }

    Ok(report)
}

fn has_cached_credentials(cache_dir: &Path) -> bool {
    open_cache(cache_dir)
        .ok()
        .and_then(|cache| cache.credentials())
        .is_some()
}

/// One worker cycle; returns how long to wait before the next one.
///
/// `session` is reused across back-to-back backfill cycles and only held while there is work.
async fn run_cycle(cache_dir: &Path, db_path: &Path, session: &mut Option<Session>) -> Duration {
    let cache_dir_check = cache_dir.to_path_buf();
    let has_credentials =
        tokio::task::spawn_blocking(move || has_cached_credentials(&cache_dir_check))
            .await
            .unwrap_or(false);
    if !has_credentials {
        return IDLE_INTERVAL;
    }

    match load_pending(db_path, 1).await {
        Ok(p) if p.is_empty() => return IDLE_INTERVAL,
        Ok(_) => {}
        Err(e) => {
            eprintln!("[warn] Genre sync could not read pending artists: {e:#}");
            return ERROR_BACKOFF;
        }
    }

    if session.as_ref().is_none_or(|s| s.is_invalid()) {
        if let Some(stale) = session.take() {
            stale.shutdown();
        }
        match connect_cached(cache_dir).await {
            Ok(fresh) => *session = Some(fresh),
            Err(e) => {
                eprintln!("[warn] Genre sync session connect failed: {e:#}");
                return ERROR_BACKOFF;
            }
        }
    }
    let Some(active) = session.as_ref() else {
        return ERROR_BACKOFF;
    };

    match sync_genres_once(active, db_path, ARTISTS_PER_CYCLE).await {
        Ok(report) => {
            let resolved = report.tagged + report.untagged + report.missing;
            if resolved > 0 {
                println!(
                    "[GENRES] Resolved {resolved} artists ({} tagged, {} without genres, {} unknown)",
                    report.tagged, report.untagged, report.missing,
                );
            }
            match report.error {
                Some((kind, message)) => {
                    eprintln!("[warn] Genre sync stopped early: {message}");
                    match kind {
                        GenreFetchErrorKind::RateLimited | GenreFetchErrorKind::Unauthorized => {
                            RATE_LIMIT_BACKOFF
                        }
                        kind if kind.is_endpoint_refusal() => UNAVAILABLE_BACKOFF,
                        _ => ERROR_BACKOFF,
                    }
                }
                None if report.more_pending => BACKFILL_PAUSE,
                None => IDLE_INTERVAL,
            }
        }
        Err(e) => {
            eprintln!("[warn] Genre sync failed: {e:#}");
            ERROR_BACKOFF
        }
    }
}

/// Spawns the genre sync loop; it exits when `shutdown_rx` flips to `true` or its sender drops.
pub fn spawn_genre_sync(
    cache_dir: PathBuf,
    db_path: PathBuf,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut session: Option<Session> = None;
        let mut wait = STARTUP_DELAY;
        loop {
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                    continue;
                }
            }
            if *shutdown_rx.borrow() {
                break;
            }
            wait = tokio::select! {
                next = run_cycle(&cache_dir, &db_path, &mut session) => next,
                _ = shutdown_rx.changed() => break,
            };
            // Only keep the extra Spotify connection open while a backfill is in progress.
            if wait != BACKFILL_PAUSE
                && let Some(done) = session.take()
            {
                done.shutdown();
            }
        }
        if let Some(open) = session.take() {
            open.shutdown();
        }
    })
}
