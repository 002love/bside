use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use librespot_core::session::Session;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::Instant;

use crate::background::AbortOnDrop;
use crate::spotify::{SmartShuffle, fetch_smart_shuffle};
use crate::web::player_hub::PlayerHub;

const PAUSE_AFTER_ERROR: Duration = Duration::from_secs(60);
const LONGEST_PAUSE: Duration = Duration::from_secs(60 * 60);

/// Asks Spotify once for every playlist that plays whether there is a Smart Shuffle for it.
pub(super) fn spawn_smart_shuffle_watch(session: Session, player: Arc<PlayerHub>) -> AbortOnDrop {
    AbortOnDrop(tokio::spawn(async move {
        let ask = |uri: String| {
            let session = session.clone();
            async move { fetch_smart_shuffle(&session, &uri).await }
        };
        watch(&player, ask).await;
    }))
}

async fn watch<A>(player: &PlayerHub, ask: impl Fn(String) -> A)
where
    A: Future<Output = anyhow::Result<SmartShuffle>>,
{
    let mut updates = player.subscribe();
    // When to ask again, and how long that pause is.
    let mut failed: HashMap<String, (Instant, Duration)> = HashMap::new();
    loop {
        for uri in player.unknown_smart_shuffles().await {
            let last = failed.get(&uri).copied();
            if last.is_some_and(|(until, _)| Instant::now() < until) {
                continue;
            }
            match ask(uri.clone()).await {
                Ok(answer) => {
                    failed.remove(&uri);
                    player.learn_smart_shuffle(uri, answer).await;
                }
                // Only the third state of the shuffle button is missing until then.
                Err(err) => {
                    if last.is_none() {
                        eprintln!("[warn] Could not ask Spotify for Smart Shuffle: {err:#}");
                    }
                    let pause = last.map_or(PAUSE_AFTER_ERROR, |(_, pause)| pause * 2);
                    let pause = pause.min(LONGEST_PAUSE);
                    failed.insert(uri, (Instant::now() + pause, pause));
                }
            }
        }
        if let Err(RecvError::Closed) = updates.recv().await {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use anyhow::anyhow;

    use super::*;
    use crate::library::model::LIKED_SONGS_URI;
    use crate::spotify::{PlayerContext, PlayerSnapshot};

    #[tokio::test(start_paused = true)]
    async fn a_question_that_fails_holds_up_no_other_and_is_not_repeated_at_once() {
        let player = PlayerHub::new(false);
        let plays = |uri: &str| PlayerSnapshot {
            context: Some(PlayerContext {
                uri: uri.to_string(),
                ..PlayerContext::liked_songs()
            }),
            ..PlayerSnapshot::default()
        };
        let asked = Mutex::new(Vec::new());
        let ask = |uri: String| {
            let is_liked = uri == LIKED_SONGS_URI;
            asked.lock().unwrap().push(uri);
            std::future::ready(match is_liked {
                true => Err(anyhow!("no answer")),
                false => Ok(SmartShuffle::default()),
            })
        };
        let take = || std::mem::take(&mut *asked.lock().unwrap());
        let steps = async {
            let settle = || tokio::time::sleep(Duration::from_millis(10));
            settle().await;
            assert!(take().is_empty());
            for (uri, wanted) in [
                ("spotify:album:one", vec![]),
                ("spotify:playlist:one", vec!["spotify:playlist:one", LIKED_SONGS_URI]),
                ("spotify:playlist:two", vec!["spotify:playlist:two"]),
            ] {
                player.publish(plays(uri)).await;
                settle().await;
                assert_eq!(take(), wanted);
            }
            tokio::time::sleep(PAUSE_AFTER_ERROR).await;
            player.publish(plays("spotify:playlist:two")).await;
            settle().await;
            assert_eq!(take(), [LIKED_SONGS_URI]);
        };
        tokio::select! {
            () = watch(&player, ask) => panic!("it never ends"),
            () = steps => {}
        }
    }
}
