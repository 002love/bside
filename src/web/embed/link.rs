//! Where a click on the now-playing card leads.
//!
//! The link in a README stays the same while the tracks change. So it points to the server that
//! draws the card, and that sends the visitor on to the track of the moment.

use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::format::spotify_uri_to_url;
use crate::spotify::search::is_valid_spotify_id;

/// Opened when there is no track, or none that is on Spotify.
const PROJECT_URL: &str = env!("CARGO_PKG_REPOSITORY");

/// Whether a URI is a track or an episode with a page on Spotify. Local files and ads have none.
/// Anything else is refused as well: nobody may use a relay to send visitors to another site.
pub(in crate::web) fn has_spotify_page(uri: &str) -> bool {
    ["spotify:track:", "spotify:episode:"]
        .iter()
        .filter_map(|prefix| uri.strip_prefix(prefix))
        .any(is_valid_spotify_id)
}

/// Sends the visitor to the track, or to bside if there is nothing to open.
pub(in crate::web) fn open_track(uri: Option<&str>) -> Response {
    let url = match uri.filter(|uri| has_spotify_page(uri)) {
        Some(uri) => spotify_uri_to_url(uri),
        None => PROJECT_URL.to_string(),
    };
    let headers = [
        (header::LOCATION, url),
        // The next click may be about another track.
        (header::CACHE_CONTROL, "no-store".to_string()),
    ];
    (StatusCode::FOUND, headers).into_response()
}
