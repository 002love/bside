use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use chrono::Utc;
use librespot_core::session::Session;

use crate::background::AbortOnDrop;
use crate::db::Database;
use crate::notify::{LIKED_SYNCED_AT_KEY, NotificationHub};
use crate::spotify::fetch_liked_track_uris;

const LIKED_SYNC_INTERVAL: Duration = Duration::from_secs(15 * 60);

/// Runs one Liked Songs fetch and applies the result: on success the set is stored in
/// SQLite and pushed to the hub; on failure the previous set stays and the error is
/// surfaced in the hub status.
async fn apply_liked_sync<Fut>(fetch: Fut, db_path: &Path, hub: &NotificationHub)
where
    Fut: std::future::Future<Output = Result<Vec<String>>>,
{
    hub.set_liked_syncing(true);
    let asked_at = Instant::now();
    match fetch.await {
        Ok(uris) => {
            let uris = hub.with_liked_here(uris, asked_at);
            let now_ms = Utc::now().timestamp_millis();
            let db_path = db_path.to_path_buf();
            let uris_for_db = uris.clone();
            let stored = tokio::task::spawn_blocking(move || -> Result<()> {
                let db = Database::open(&db_path)?;
                db.replace_liked_tracks(&uris_for_db, now_ms)?;
                db.set_setting_json(LIKED_SYNCED_AT_KEY, &now_ms)
            })
            .await;
            match stored {
                Ok(Ok(())) => hub.set_liked(uris.into_iter().collect(), now_ms),
                Ok(Err(err)) => {
                    eprintln!("[warn] Failed to store Liked Songs: {err:#}");
                    hub.set_liked_error(Some(format!("Could not save Liked Songs: {err}")));
                }
                Err(err) => {
                    eprintln!("[warn] Liked Songs store task panicked: {err}");
                    hub.set_liked_error(Some("Could not save Liked Songs".to_string()));
                }
            }
        }
        Err(err) => {
            eprintln!("[warn] Liked Songs sync failed: {err:#}");
            hub.set_liked_error(Some(format!("{err:#}")));
        }
    }
    hub.set_liked_syncing(false);
}

/// Keeps the account's Liked Songs fresh for the lifetime of one Spotify session:
/// syncs right away, then every [`LIKED_SYNC_INTERVAL`] and whenever the UI asks.
pub(super) fn spawn_liked_sync(
    session: Session,
    db_path: PathBuf,
    hub: Arc<NotificationHub>,
) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        let mut tick = tokio::time::interval(LIKED_SYNC_INTERVAL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                _ = hub.liked_sync_requested() => {}
            }
            if session.is_invalid() {
                hub.set_liked_error(Some("Spotify session ended".to_string()));
                return;
            }
            apply_liked_sync(fetch_liked_track_uris(&session), &db_path, &hub).await;
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::web::server::load_notification_hub;
    use crate::web::tests::make_temp_db_path;

    #[tokio::test]
    async fn liked_sync_success_persists_and_updates_hub() {
        let db_path = make_temp_db_path("liked-sync-success");
        {
            let db = Database::open(&db_path).expect("open db");
            db.replace_liked_tracks(&["spotify:track:unliked".to_string()], 1_000)
                .expect("seed liked");
        }
        let hub = NotificationHub::default();

        apply_liked_sync(
            async {
                Ok(vec![
                    "spotify:track:a".to_string(),
                    "spotify:track:b".to_string(),
                ])
            },
            &db_path,
            &hub,
        )
        .await;

        let status = hub.liked_status();
        assert_eq!(status.count, 2);
        assert!(status.synced_at_ms.is_some());
        assert!(!status.syncing);
        assert_eq!(status.error, None);

        let reloaded = load_notification_hub(&db_path);
        assert_eq!(reloaded.liked_status().count, 2);
        assert_eq!(reloaded.liked_status().synced_at_ms, status.synced_at_ms);

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn a_song_saved_during_a_sync_is_not_lost_again() {
        let db_path = make_temp_db_path("liked-sync-here");
        let hub = NotificationHub::default();
        let (new, gone) = (
            "spotify:track:new".to_string(),
            "spotify:track:gone".to_string(),
        );
        let list = async {
            hub.note_liked(std::slice::from_ref(&new), true);
            hub.note_liked(std::slice::from_ref(&gone), false);
            Ok(vec!["spotify:track:a".to_string(), gone.clone()])
        };
        apply_liked_sync(list, &db_path, &hub).await;

        let stored = Database::open(&db_path)
            .unwrap()
            .liked_track_uris()
            .unwrap();
        assert!(stored.contains(&new) && !stored.contains(&gone));
        assert_eq!(hub.liked_status().count, 2);

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn liked_sync_failure_keeps_previous_set_and_db() {
        let db_path = make_temp_db_path("liked-sync-failure");
        {
            let db = Database::open(&db_path).expect("open db");
            db.replace_liked_tracks(&["spotify:track:old".to_string()], 1_000)
                .expect("seed liked");
        }
        let hub = load_notification_hub(&db_path);

        apply_liked_sync(
            async { Err(anyhow::anyhow!("context-resolve 503")) },
            &db_path,
            &hub,
        )
        .await;

        let status = hub.liked_status();
        assert_eq!(status.count, 1);
        assert!(!status.syncing);
        assert!(status.error.as_deref().is_some_and(|e| e.contains("503")));
        let stored = Database::open(&db_path)
            .unwrap()
            .liked_track_uris()
            .unwrap();
        assert!(stored.contains("spotify:track:old"));

        let _ = std::fs::remove_file(&db_path);
    }
}
