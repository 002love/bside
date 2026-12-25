//! Spotify's DJ. It has the address of a playlist, but no songs in it: they come from a session that
//! Spotify makes up for the account. The player needs the address of that session. With the
//! playlist alone it only stops what is playing.

use librespot_core::session::Session;
use serde_json::Value;

use super::models::SPOTIFY_DJ_PLAYLIST_ID;
use super::playlists::get_json;
use super::service::ServiceError;

pub fn dj_uri() -> String {
    format!("spotify:playlist:{SPOTIFY_DJ_PLAYLIST_ID}")
}

/// Where the player gets what the DJ plays.
pub async fn fetch_session_url(session: &Session) -> Result<String, ServiceError> {
    let path = format!("/playlist/v2/playlist/{SPOTIFY_DJ_PLAYLIST_ID}?decorate=attributes&length=0");
    session_url(&get_json(session, &path).await?).ok_or(ServiceError::NotFound)
}

fn session_url(playlist: &Value) -> Option<String> {
    playlist["attributes"]["formatAttributes"]
        .as_array()?
        .iter()
        .find(|attribute| attribute["key"] == "lexicon_context_url")?["value"]
        .as_str()
        .filter(|url| !url.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn finds_the_session_among_the_attributes() {
        let url = "hm://lexicon-session-provider/context-resolve/v2/session?contextUri=x";
        let playlist = json!({ "attributes": { "name": "DJ", "formatAttributes": [
            { "key": "lexicon_set_type", "value": "your_dj" },
            { "key": "lexicon_context_url", "value": url },
        ] } });
        assert_eq!(session_url(&playlist).as_deref(), Some(url));
        assert_eq!(session_url(&json!({ "attributes": { "name": "DJ" } })), None);
    }
}
