//! The first page of a song or playlist station, in Spotify's order.

use base64::{Engine, engine::general_purpose::STANDARD};
use librespot_core::{SpotifyId, session::Session};
use serde_json::Value;

use super::playlists::get_json;
use super::service::ServiceError;

pub(crate) async fn tracks(session: &Session, station: &str) -> Result<Vec<String>, ServiceError> {
    // The player resolves the same context. Some stations give only a link to the first
    // page. Ask Apollo directly in that case, never following an arbitrary URL.
    let path = format!("/context-resolve/v1/{station}");
    match get_json(session, &path).await {
        Ok(context) => {
            let songs = track_uris(&context);
            if !songs.is_empty() {
                return Ok(songs);
            }
        }
        Err(ServiceError::NotFound) => {}
        Err(problem) => return Err(problem),
    }
    let path = format!("/radio-apollo/v3/tracks/{station}?autoplay=false&count=50");
    let tracks = track_uris(&get_json(session, &path).await?);
    if tracks.is_empty() {
        return Err(ServiceError::NotFound);
    }
    Ok(tracks)
}

fn track_uris(answer: &Value) -> Vec<String> {
    let pages = answer["pages"].as_array().into_iter().flatten();
    std::iter::once(answer)
        .chain(pages)
        .flat_map(|page| page["tracks"].as_array().into_iter().flatten())
        .filter_map(track_uri)
        .take(50)
        .collect()
}

fn track_uri(track: &Value) -> Option<String> {
    if let Some(uri) = track["uri"].as_str().filter(|uri| !uri.is_empty()) {
        let id = uri.strip_prefix("spotify:track:")?;
        return (!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()))
            .then(|| uri.to_string());
    }
    // Apollo gives a base62 ID, while context pages can give a binary GID alone.
    if let Some(id) = track["original_gid"]
        .as_str()
        .filter(|s| SpotifyId::from_base62(s).is_ok())
    {
        return Some(format!("spotify:track:{id}"));
    }
    let gid = track["gid"].as_str()?;
    let id = SpotifyId::from_base16(gid)
        .ok()
        .or_else(|| SpotifyId::from_raw(&STANDARD.decode(gid).ok()?).ok())?;
    Some(format!("spotify:track:{}", id.to_base62().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_context_pages_and_direct_station_tracks_in_order() {
        let page = json!({"tracks": [
            {"uri": "spotify:track:b"},
            {"uri": "spotify:episode:other"},
            {"gid": "AAAAAAAAAAAAAAAAAAAAAQ=="},
            {"gid": "invalid"},
            {"original_gid": "0000000000000000000002"},
            {"uri": "spotify:track:a"}
        ]});
        let expected = [
            "spotify:track:b",
            "spotify:track:0000000000000000000001",
            "spotify:track:0000000000000000000002",
            "spotify:track:a",
        ];
        assert_eq!(track_uris(&page), expected);
        assert_eq!(track_uris(&json!({"pages": [page]})), expected);
        assert!(track_uris(&json!({"pages": [{"page_url": "hm://example"}]})).is_empty());
    }
}
