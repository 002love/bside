//! The media keys while we follow somebody else's Spotify Jam and the app shows a server.
//!
//! The player here only plays along. What is meant for everyone has to go to the Jam, and only the
//! server knows it. With a server inside the app, [`SoloistManager`] sees to that by itself.

use std::time::Duration;

use bside::soloist::{MediaCommand, SoloistManager};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use super::now_ms;
use crate::AppState;
use crate::hotkeys::{get_json, post_json};

/// A server that is gone must not keep the keys from working here.
const SERVER_ANSWERS_IN: Duration = Duration::from_millis(700);

pub(super) async fn run(app: &AppHandle, soloist: &SoloistManager, command: MediaCommand) {
    if soloist.player_hub().await.is_some() {
        return soloist.handle_media_command(command).await;
    }
    let playback = soloist.snapshot().await.playback;
    if playback.is_idle() {
        return soloist.handle_media_command(command).await;
    }
    let command = match command {
        MediaCommand::TogglePlayPause if playback.is_playing && !playback.is_paused => {
            MediaCommand::Pause
        }
        MediaCommand::TogglePlayPause => MediaCommand::Play,
        MediaCommand::Stop => MediaCommand::Pause,
        MediaCommand::SeekBy(by_ms) => {
            MediaCommand::SeekTo((playback.estimated_position_ms(now_ms()) + by_ms).max(0))
        }
        command => command,
    };
    let Some((action, body)) = request(&command) else {
        return soloist.handle_media_command(command).await;
    };
    if matches!(command, MediaCommand::Pause) {
        // Silence does not wait for anybody. The server only has to know that it was us.
        soloist.handle_media_command(command).await;
        tell_jam(app, action, &body).await;
    } else if !tell_jam(app, action, &body).await {
        soloist.handle_media_command(command).await;
    }
}

/// The same as the buttons on the page ask for. `None` for what is only for the player here.
fn request(command: &MediaCommand) -> Option<(&'static str, Value)> {
    Some(match command {
        MediaCommand::Play => ("resume", json!({})),
        MediaCommand::Pause => ("pause", json!({})),
        MediaCommand::Next => ("next", json!({})),
        MediaCommand::Previous => ("previous", json!({})),
        MediaCommand::SeekTo(position_ms) => ("seek", json!({ "position_ms": position_ms })),
        MediaCommand::SetShuffle(enabled) => ("shuffle", json!({ "enabled": enabled })),
        MediaCommand::SetRepeat(mode) => ("repeat", json!({ "mode": mode })),
        _ => return None,
    })
}

/// Whether our own player follows a Spotify Jam of somebody else. bside's own Jams notice by
/// themselves what the player does.
fn follows_spotify_jam(jam: &Value) -> bool {
    jam["protocol"] == "spotify" && jam["role"] == "member" && jam["shared_speaker"] != true
}

/// `false` if this is not about a Jam.
async fn tell_jam(app: &AppHandle, action: &str, body: &Value) -> bool {
    let Some(dashboard) = app.try_state::<AppState>().map(|state| state.dashboard.clone()) else {
        return false;
    };
    let http = reqwest::Client::new();
    let jam = get_json(&http, &dashboard, "/api/jam", None);
    match tokio::time::timeout(SERVER_ANSWERS_IN, jam).await {
        Ok(Ok(jam)) if follows_spotify_jam(&jam) => {}
        _ => return false,
    }
    let path = format!("/api/player/{action}");
    if let Err(err) = post_json(&http, &dashboard, &path, body).await {
        eprintln!("[warn] The Jam did not take the media key: {err}");
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_listener_of_a_spotify_jam_asks_the_server() {
        let jam = |protocol: &str, role: &str, shared_speaker: bool| {
            json!({ "protocol": protocol, "role": role, "shared_speaker": shared_speaker })
        };
        assert!(follows_spotify_jam(&jam("spotify", "member", false)));
        assert!(!follows_spotify_jam(&jam("spotify", "member", true)));
        assert!(!follows_spotify_jam(&jam("spotify", "host", false)));
        assert!(!follows_spotify_jam(&jam("bside", "member", false)));
        assert!(!follows_spotify_jam(&json!({ "protocol": null, "role": "none" })));
    }

    #[test]
    fn keys_ask_for_the_same_as_the_buttons_on_the_page() {
        assert_eq!(request(&MediaCommand::Next), Some(("next", json!({}))));
        let seek = Some(("seek", json!({ "position_ms": 42 })));
        assert_eq!(request(&MediaCommand::SeekTo(42)), seek);
        assert_eq!(request(&MediaCommand::SetVolume(5)), None);
    }
}
