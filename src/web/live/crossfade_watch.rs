use std::sync::Arc;
use std::time::Duration;

use librespot_core::session::Session;

use crate::background::AbortOnDrop;
use crate::spotify::fetch_crossfade_ms;
use crate::web::player_hub::PlayerHub;

/// Songs do not end more often than this, and neither does anyone change the setting.
const PAUSE_BETWEEN_REQUESTS: Duration = Duration::from_secs(60);

/// Keeps the player informed of the account's Crossfade setting for the lifetime of one Spotify
/// session. Asks right away, and again only when a song did not end where it should have.
pub(super) fn spawn_crossfade_watch(session: Session, player: Arc<PlayerHub>) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        loop {
            match fetch_crossfade_ms(&session).await {
                Ok(crossfade_ms) => player.set_crossfade_setting(crossfade_ms).await,
                // The player still learns it from how the songs end.
                Err(err) => eprintln!("[warn] Could not ask Spotify for the crossfade: {err:#}"),
            }
            tokio::time::sleep(PAUSE_BETWEEN_REQUESTS).await;
            player.crossfade_surprise().await;
        }
    }))
}
