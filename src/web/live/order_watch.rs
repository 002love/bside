use std::sync::Arc;
use std::time::Duration;

use crate::background::AbortOnDrop;
use crate::web::player_hub::PlayerHub;

/// How long to wait before a player that refused is asked again, each time.
const TRY_AGAIN_IN: [Duration; 3] = [
    Duration::from_millis(700),
    Duration::from_secs(2),
    Duration::from_secs(5),
];

/// Hands the player the next songs of a playlist that plays in an order it does not have.
pub(super) fn spawn_order_watch(player: Arc<PlayerHub>) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        loop {
            player.order_due().await;
            // After the last try, the next thing the player says is another occasion.
            for pause in TRY_AGAIN_IN {
                let Err(err) = player.keep_order().await else {
                    break;
                };
                log::info!("The player did not take the next songs of an order: {err}");
                tokio::time::sleep(pause).await;
            }
        }
    }))
}
