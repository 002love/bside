//! Background worker that keeps the `artist_genres` cache filled for logged artists.
//!
//! Uses Spotify's internal `spclient` Extended Metadata service (`TRACK_DESCRIPTOR` + `ARTIST_V4`
//! fallback), completely avoiding the rate-limited public Web API (`api.spotify.com/v1/artists`).
//! Opens a short-lived session only while there is pending work and wakes up promptly when new
//! history is synced or imported.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use chrono::Utc;
use librespot_core::session::Session;
use tokio::sync::{Notify, watch};

use crate::db::Database;
use crate::spotify::{
    ARTIST_BATCH_LIMIT, ArtistGenreQuery, GenreFetchErrorKind, connect_cached,
    fetch_artist_genres_with_tracks, fetch_history_tracks_checked, open_cache,
};

/// Artists resolved per cycle.
const ARTISTS_PER_CYCLE: usize = ARTIST_BATCH_LIMIT;
/// Tracks enriched via `TRACK_V4` per cycle (resumable across cycles via keyset cursor).
const TRACKS_ENRICH_PER_CYCLE: usize = 200;
/// Most-played tracks sampled per pending artist for batched `TRACK_DESCRIPTOR` lookup.
const SAMPLE_TRACKS_PER_ARTIST: usize = 4;
const STARTUP_DELAY: Duration = Duration::from_secs(15);
const BACKFILL_PAUSE: Duration = Duration::from_secs(5);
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

async fn load_pending(db_path: &Path, limit: usize) -> Result<Vec<ArtistGenreQuery>> {
    let db_path = db_path.to_path_buf();
    tokio::task::spawn_blocking(move || -> Result<Vec<ArtistGenreQuery>> {
        let db = Database::open(&db_path)?;
        let pending = db.pending_genre_artists_with_tracks(
            Utc::now().timestamp_millis(),
            limit,
            SAMPLE_TRACKS_PER_ARTIST,
        )?;
        Ok(pending
            .into_iter()
            .map(|p| ArtistGenreQuery {
                artist_uri: p.artist_uri,
                artist_name: (!p.artist_name.trim().is_empty()).then_some(p.artist_name),
                track_uris: p.sample_track_uris,
            })
            .collect())
    })
    .await?
}

async fn load_missing_tracks_batch(db_path: &Path) -> Result<(i64, Vec<(i64, String)>)> {
    let db_path = db_path.to_path_buf();
    tokio::task::spawn_blocking(move || -> Result<(i64, Vec<(i64, String)>)> {
        let db = Database::open(&db_path)?;
        let cursor = db.track_enrich_cursor()?;
        let rows = db.tracks_missing_metadata_after(cursor, TRACKS_ENRICH_PER_CYCLE)?;
        Ok((cursor, rows))
    })
    .await?
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnrichOutcome {
    Done { more_tracks: bool },
    Transient { rate_limited: bool },
}

/// Resumable keyset-paginated `TRACK_V4` enrichment for tracks imported from local Extended
/// Streaming History exports. Unlocks `artist_uri`, `cover_url`, and `duration_ms` so genre sync
/// can cover imported artists too, and never stalls on tracks permanently lacking covers.
async fn enrich_missing_tracks_once(
    session: &Session,
    db_path: &Path,
    rows: Vec<(i64, String)>,
) -> Result<EnrichOutcome> {
    if rows.is_empty() {
        return Ok(EnrichOutcome::Done { more_tracks: false });
    }
    let last_id = rows.last().map(|(id, _)| *id).unwrap_or(0);
    let more_tracks = rows.len() >= TRACKS_ENRICH_PER_CYCLE;
    let uris: Vec<String> = rows.into_iter().map(|(_, uri)| uri).collect();

    let fetched = fetch_history_tracks_checked(session, &uris).await?;
    let incomplete = fetched.incomplete;
    let rate_limited = fetched.rate_limited;
    let tracks = fetched.tracks;
    let db_path = db_path.to_path_buf();
    tokio::task::spawn_blocking(move || -> Result<()> {
        let db = Database::open(&db_path)?;
        if !tracks.is_empty() {
            let _ = db.update_track_metadata_batch(&tracks)?;
        }
        // Only advance the keyset cursor when the batch had no transient failures.
        if !incomplete && last_id > 0 {
            db.set_track_enrich_cursor(last_id)?;
        }
        Ok(())
    })
    .await??;

    if incomplete {
        Ok(EnrichOutcome::Transient { rate_limited })
    } else {
        Ok(EnrichOutcome::Done { more_tracks })
    }
}

fn backoff_for_error(kind: GenreFetchErrorKind) -> Duration {
    match kind {
        GenreFetchErrorKind::RateLimited | GenreFetchErrorKind::Unauthorized => RATE_LIMIT_BACKOFF,
        kind if kind.is_endpoint_refusal() => UNAVAILABLE_BACKOFF,
        _ => ERROR_BACKOFF,
    }
}

fn next_wait_after_genre_report(report: &GenreSyncReport, more_work: bool) -> Duration {
    let resolved = report.tagged + report.untagged + report.missing;
    match &report.error {
        Some((kind, _)) => backoff_for_error(*kind),
        // Avoid a 5-second infinite hot-loop if Spotify silently omitted every requested artist.
        None if report.requested > 0 && resolved == 0 => ERROR_BACKOFF,
        None if (report.more_pending && resolved > 0) || more_work => BACKFILL_PAUSE,
        None => IDLE_INTERVAL,
    }
}

/// Fetches and stores genres for up to `max_artists` pending artists using `session`.
pub async fn sync_genres_once(
    session: &Session,
    db_path: &Path,
    max_artists: usize,
) -> Result<GenreSyncReport> {
    let pending = load_pending(db_path, max_artists).await?;
    sync_genres_for_pending(session, db_path, pending, max_artists).await
}

async fn sync_genres_for_pending(
    session: &Session,
    db_path: &Path,
    pending: Vec<ArtistGenreQuery>,
    max_artists: usize,
) -> Result<GenreSyncReport> {
    let mut report = GenreSyncReport {
        requested: pending.len(),
        more_pending: max_artists > 0 && pending.len() >= max_artists,
        ..Default::default()
    };
    if pending.is_empty() {
        return Ok(report);
    }

    let (result, error) = fetch_artist_genres_with_tracks(session, &pending).await;
    report.tagged = result.found.iter().filter(|a| !a.genres.is_empty()).count();
    report.untagged = result.found.len() - report.tagged;
    report.missing = result.missing.len();
    report.error = error.map(|e| (e.kind, e.message));

    if !result.found.is_empty() || !result.missing.is_empty() {
        let db_path = db_path.to_path_buf();
        let store_res = tokio::task::spawn_blocking(move || -> Result<()> {
            let db = Database::open(&db_path)?;
            db.store_artist_genres(
                &result.found,
                &result.missing,
                Utc::now().timestamp_millis(),
            )
        })
        .await?;
        if let Err(db_err) = store_res {
            // Preserve a stronger Spotify error (e.g. RateLimited) if one also occurred.
            if report.error.is_none() {
                return Err(db_err);
            }
            eprintln!("[warn] Genre sync failed storing partial batch: {db_err:#}");
        }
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

    let missing_tracks = match load_missing_tracks_batch(db_path).await {
        Ok((_, rows)) => rows,
        Err(e) => {
            eprintln!("[warn] Track metadata enrichment could not read pending tracks: {e:#}");
            Vec::new()
        }
    };

    let pending = match load_pending(db_path, ARTISTS_PER_CYCLE).await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[warn] Genre sync could not read pending artists: {e:#}");
            return ERROR_BACKOFF;
        }
    };

    if missing_tracks.is_empty() && pending.is_empty() {
        return IDLE_INTERVAL;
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

    let mut more_work = false;
    let mut pending = pending;
    if !missing_tracks.is_empty() {
        match enrich_missing_tracks_once(active, db_path, missing_tracks).await {
            Ok(EnrichOutcome::Done { more_tracks }) => {
                more_work |= more_tracks;
                // Newly enriched tracks may have just populated `artist_uri` for pending genres.
                if pending.len() < ARTISTS_PER_CYCLE
                    && let Ok(fresh_pending) = load_pending(db_path, ARTISTS_PER_CYCLE).await
                {
                    pending = fresh_pending;
                }
            }
            Ok(EnrichOutcome::Transient { rate_limited }) => {
                if rate_limited {
                    eprintln!("[warn] Track metadata enrichment rate-limited; backing off");
                    return RATE_LIMIT_BACKOFF;
                }
                eprintln!("[warn] Track metadata enrichment had transient errors; backing off");
                return ERROR_BACKOFF;
            }
            Err(e) => {
                eprintln!("[warn] Track metadata enrichment failed: {e:#}");
                return ERROR_BACKOFF;
            }
        }
    }

    if pending.is_empty() {
        return if more_work {
            BACKFILL_PAUSE
        } else {
            IDLE_INTERVAL
        };
    }

    match sync_genres_for_pending(active, db_path, pending, ARTISTS_PER_CYCLE).await {
        Ok(report) => {
            let resolved = report.tagged + report.untagged + report.missing;
            if resolved > 0 {
                println!(
                    "[GENRES] Resolved {resolved} artists ({} tagged, {} without genres, {} unknown)",
                    report.tagged, report.untagged, report.missing,
                );
            }
            if let Some((_, ref message)) = report.error {
                eprintln!("[warn] Genre sync stopped early: {message}");
            } else if report.requested > 0 && resolved == 0 {
                eprintln!(
                    "[warn] Genre sync resolved 0 of {} requested artists; backing off",
                    report.requested
                );
            }
            next_wait_after_genre_report(&report, more_work)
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
    shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    spawn_genre_sync_with_wakeup(cache_dir, db_path, Arc::new(Notify::new()), shutdown_rx)
}

/// Spawns the genre sync loop with a wakeup signal used when new listens are imported or
/// credentials become available while idle.
pub fn spawn_genre_sync_with_wakeup(
    cache_dir: PathBuf,
    db_path: PathBuf,
    wakeup: Arc<Notify>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut session: Option<Session> = None;
        let mut wait = STARTUP_DELAY;
        loop {
            // Only wake early while idle; never bypass startup delay, inter-batch backfill
            // pacing, or explicit error/rate-limit backoff windows.
            let allow_wakeup = wait == IDLE_INTERVAL;
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = wakeup.notified(), if allow_wakeup => {}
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_progress_genre_batch_backs_off_instead_of_hot_looping() {
        let report = GenreSyncReport {
            requested: 50,
            tagged: 0,
            untagged: 0,
            missing: 0,
            more_pending: true,
            error: None,
        };
        assert_eq!(next_wait_after_genre_report(&report, false), ERROR_BACKOFF);
        assert_eq!(next_wait_after_genre_report(&report, true), ERROR_BACKOFF);
    }

    #[test]
    fn forward_progress_continues_backfill_and_errors_back_off() {
        let progressing = GenreSyncReport {
            requested: 50,
            tagged: 12,
            untagged: 3,
            missing: 1,
            more_pending: true,
            error: None,
        };
        assert_eq!(
            next_wait_after_genre_report(&progressing, false),
            BACKFILL_PAUSE
        );

        let finished = GenreSyncReport {
            requested: 10,
            tagged: 10,
            untagged: 0,
            missing: 0,
            more_pending: false,
            error: None,
        };
        assert_eq!(next_wait_after_genre_report(&finished, false), IDLE_INTERVAL);
        assert_eq!(next_wait_after_genre_report(&finished, true), BACKFILL_PAUSE);

        let rate_limited = GenreSyncReport {
            requested: 50,
            tagged: 5,
            untagged: 0,
            missing: 0,
            more_pending: true,
            error: Some((GenreFetchErrorKind::RateLimited, "429".to_string())),
        };
        assert_eq!(
            next_wait_after_genre_report(&rate_limited, true),
            RATE_LIMIT_BACKOFF
        );
    }
}
