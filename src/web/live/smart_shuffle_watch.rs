use std::sync::Arc;
use std::time::Duration;

use librespot_core::session::Session;
use tokio::sync::broadcast::error::RecvError;

use crate::background::AbortOnDrop;
use crate::spotify::fetch_smart_shuffle;
use crate::web::player_hub::PlayerHub;

const PAUSE_AFTER_ERROR: Duration = Duration::from_secs(60);

/// Asks Spotify once for every playlist that plays whether there is a Smart Shuffle for it.
pub(super) fn spawn_smart_shuffle_watch(session: Session, player: Arc<PlayerHub>) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        let mut updates = player.subscribe();
        loop {
            while let Some(context_uri) = player.unknown_smart_shuffle().await {
                match fetch_smart_shuffle(&session, &context_uri).await {
                    Ok(answer) => player.learn_smart_shuffle(context_uri, answer).await,
                    // Only the third state of the shuffle button is missing until then.
                    Err(err) => {
                        eprintln!("[warn] Could not ask Spotify for Smart Shuffle: {err:#}");
                        tokio::time::sleep(PAUSE_AFTER_ERROR).await;
                    }
                }
            }
            if let Err(RecvError::Closed) = updates.recv().await {
                return;
            }
        }
    }))
}
