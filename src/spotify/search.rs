//! Spotify track search & direct URI/URL lookup proxied through the host's librespot session.
//!
//! Supports three paths so guests can always find and queue songs without logging into Spotify:
//! 1. Direct Spotify track URI or URL (`spotify:track:...` / `https://open.spotify.com/track/...`),
//!    resolved via `spclient` extended metadata (`TRACK_V4`).
//! 2. Spotify Web API `/v1/search?type=track` using the host session's `login5` bearer token.
//! 3. `spclient` context-resolve search (`spotify:search:<query>`) + batched `TRACK_V4` metadata
//!    enrichment as a fallback when Web API search is unavailable or restricted.

use std::collections::HashSet;
use std::time::Duration;

use anyhow::{Result, anyhow};
use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, HeaderValue};
use http::{Method, Request};
use librespot_core::session::Session;
use serde::{Deserialize, Serialize};
use url::Url;

use super::metadata::{ItemMetadata, build_track_from_proto, fetch_items_metadata};
use super::models::{FriendTrack, NamedUri};

const WEB_API_SEARCH_URL: &str = "https://api.spotify.com/v1/search";
const SEARCH_TIMEOUT: Duration = Duration::from_secs(8);
const DEFAULT_SEARCH_LIMIT: usize = 10;
const MAX_SEARCH_LIMIT: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchTrackItem {
    pub uri: String,
    pub name: String,
    pub artists: Vec<NamedUri>,
    pub all_artists: String,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<i64>,
    pub explicit: Option<bool>,
    pub spotify_url: String,
}

impl SearchTrackItem {
    pub fn minimal_from_uri(uri: &str) -> Self {
        let spotify_url = spotify_track_web_url(uri);
        Self {
            uri: uri.to_string(),
            name: uri.to_string(),
            artists: Vec::new(),
            all_artists: String::new(),
            album_name: None,
            cover_url: None,
            duration_ms: None,
            explicit: None,
            spotify_url,
        }
    }

    pub fn from_friend_track(track: FriendTrack) -> Self {
        let all_artists = track
            .artists
            .iter()
            .map(|a| a.name.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let spotify_url = spotify_track_web_url(&track.uri);
        Self {
            uri: track.uri,
            name: track.name,
            artists: track.artists,
            all_artists,
            album_name: track.album.map(|a| a.name).filter(|s| !s.is_empty()),
            cover_url: track.cover_url.or(track.image_url),
            duration_ms: track.duration_ms,
            explicit: track.explicit,
            spotify_url,
        }
    }
}

pub(crate) fn is_valid_spotify_id(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub fn spotify_track_web_url(uri: &str) -> String {
    if let Some(id) = uri.trim().strip_prefix("spotify:track:")
        && is_valid_spotify_id(id)
    {
        return format!("https://open.spotify.com/track/{id}");
    }
    "https://open.spotify.com".to_string()
}

/// Parses a Spotify track URI (`spotify:track:<id>`) or share URL
/// (`https://open.spotify.com/track/<id>`, `https://open.spotify.com/intl-xx/track/<id>`,
/// `https://play.spotify.com/track/<id>`) into canonical `spotify:track:<id>` form.
pub fn parse_spotify_track_uri(input: &str) -> Option<String> {
    let trimmed = input
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim_matches('<')
        .trim_matches('>')
        .trim();
    if trimmed.is_empty() {
        return None;
    }

    // Raw spotify:track:<id> (optionally with query/fragment stripped)
    if let Some(rest) = trimmed
        .strip_prefix("spotify:track:")
        .or_else(|| trimmed.strip_prefix("SPOTIFY:TRACK:"))
    {
        let id = rest.split(['?', '#', '&', ' ']).next().unwrap_or("");
        if is_valid_spotify_id(id) {
            return Some(format!("spotify:track:{id}"));
        }
        return None;
    }

    // Handle bare open.spotify.com/... without scheme
    let url_candidate = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with("open.spotify.com/") || trimmed.starts_with("play.spotify.com/") {
        format!("https://{trimmed}")
    } else {
        return None;
    };

    let url = Url::parse(&url_candidate).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if host != "open.spotify.com" && host != "play.spotify.com" {
        return None;
    }

    let segments: Vec<&str> = url
        .path_segments()?
        .filter(|s| !s.is_empty())
        .collect();
    // Accept /track/<id> or /intl-<locale>/track/<id> or /embed/track/<id>
    let track_idx = segments.iter().position(|s| s.eq_ignore_ascii_case("track"))?;
    let id = segments.get(track_idx + 1)?;
    if is_valid_spotify_id(id) {
        Some(format!("spotify:track:{id}"))
    } else {
        None
    }
}

/// Encodes a search query for Spotify's `spotify:search:<query>` context URI
/// (spaces become `+`, non-unreserved bytes percent-encoded).
pub(crate) fn encode_search_context_query(query: &str) -> String {
    let words: Vec<&str> = query.split_whitespace().collect();
    let joined = words.join(" ");
    let mut out = String::with_capacity(joined.len() * 2);
    for b in joined.bytes() {
        if b == b' ' {
            out.push('+');
        } else if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

#[derive(Debug, Deserialize)]
struct WebApiSearchEnvelope {
    tracks: Option<WebApiTracksPage>,
}

#[derive(Debug, Deserialize)]
struct WebApiTracksPage {
    #[serde(default)]
    items: Vec<Option<WebApiTrack>>,
}

#[derive(Debug, Deserialize)]
struct WebApiTrack {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    uri: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    duration_ms: Option<i64>,
    #[serde(default)]
    explicit: Option<bool>,
    #[serde(default)]
    artists: Vec<WebApiArtistRef>,
    #[serde(default)]
    album: Option<WebApiAlbumRef>,
}

#[derive(Debug, Deserialize)]
struct WebApiArtistRef {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    uri: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WebApiAlbumRef {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    images: Vec<WebApiImage>,
}

#[derive(Debug, Deserialize)]
struct WebApiImage {
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    width: Option<u32>,
}

fn pick_best_image(images: &[WebApiImage]) -> Option<String> {
    // Prefer medium/large (~300px) cover for crisp mobile thumbnails, fallback to first non-empty.
    images
        .iter()
        .filter(|img| img.url.as_deref().is_some_and(|u| !u.trim().is_empty()))
        .min_by_key(|img| {
            let w = img.width.unwrap_or(640) as i32;
            (w - 300).abs()
        })
        .and_then(|img| img.url.clone())
}

pub(crate) fn parse_web_api_search_response(raw: &[u8]) -> Result<Vec<SearchTrackItem>> {
    let envelope: WebApiSearchEnvelope = serde_json::from_slice(raw)
        .map_err(|e| anyhow!("Invalid Spotify search response: {e}"))?;
    let Some(page) = envelope.tracks else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for item in page.items.into_iter().flatten() {
        let uri = item
            .uri
            .filter(|u| u.starts_with("spotify:track:"))
            .or_else(|| {
                item.id
                    .filter(|id| is_valid_spotify_id(id))
                    .map(|id| format!("spotify:track:{id}"))
            });
        let Some(uri) = uri else {
            continue;
        };
        let name = item
            .name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| uri.clone());
        let artists: Vec<NamedUri> = item
            .artists
            .into_iter()
            .filter_map(|a| {
                let name = a.name?.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                let artist_uri = a
                    .uri
                    .filter(|u| !u.is_empty())
                    .or_else(|| a.id.map(|id| format!("spotify:artist:{id}")))
                    .unwrap_or_default();
                Some(NamedUri {
                    uri: artist_uri,
                    name,
                })
            })
            .collect();
        let all_artists = artists
            .iter()
            .map(|a| a.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let (album_name, cover_url) = match item.album {
            Some(album) => (
                album.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                pick_best_image(&album.images),
            ),
            None => (None, None),
        };
        let spotify_url = spotify_track_web_url(&uri);
        out.push(SearchTrackItem {
            uri,
            name,
            artists,
            all_artists,
            album_name,
            cover_url,
            duration_ms: item.duration_ms.filter(|&d| d > 0),
            explicit: item.explicit,
            spotify_url,
        });
    }
    Ok(out)
}

async fn search_via_web_api(
    session: &Session,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchTrackItem>> {
    let mut url = Url::parse(WEB_API_SEARCH_URL)?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("type", "track")
        .append_pair("limit", &limit.to_string());

    let token = session
        .login5()
        .auth_token()
        .await
        .map_err(|e| anyhow!("Failed to obtain login5 auth token: {e}"))?;
    let auth = HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token))
        .map_err(|e| anyhow!("Invalid authorization header: {e}"))?;

    let request = Request::builder()
        .method(Method::GET)
        .uri(url.as_str())
        .header(ACCEPT, HeaderValue::from_static("application/json"))
        .header(AUTHORIZATION, auth)
        .body(Bytes::new())?;

    let body = tokio::time::timeout(SEARCH_TIMEOUT, session.http_client().request_body(request))
        .await
        .map_err(|_| anyhow!("Spotify search request timed out"))?
        .map_err(|e| anyhow!("Spotify search request failed: {e}"))?;

    parse_web_api_search_response(&body)
}

async fn search_via_spclient_context(
    session: &Session,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchTrackItem>> {
    let encoded = encode_search_context_query(query);
    if encoded.is_empty() {
        return Ok(Vec::new());
    }
    let context_uri = format!("spotify:search:{encoded}");
    let ctx = tokio::time::timeout(SEARCH_TIMEOUT, session.spclient().get_context(&context_uri))
        .await
        .map_err(|_| anyhow!("Spotify context search timed out"))?
        .map_err(|e| anyhow!("Spotify context search failed: {e}"))?;

    let mut uris = Vec::new();
    let mut seen = HashSet::new();
    for page in &ctx.pages {
        for track in &page.tracks {
            let uri = track.uri().trim();
            if uri.starts_with("spotify:track:") && seen.insert(uri.to_string()) {
                uris.push(uri.to_string());
                if uris.len() >= limit {
                    break;
                }
            }
        }
        if uris.len() >= limit {
            break;
        }
    }

    if uris.is_empty() {
        return Ok(Vec::new());
    }

    let meta_map = tokio::time::timeout(SEARCH_TIMEOUT, fetch_items_metadata(session, &uris))
        .await
        .map_err(|_| anyhow!("Track metadata lookup timed out"))??;

    let mut out = Vec::with_capacity(uris.len());
    for uri in uris {
        if let Some(ItemMetadata::Track(proto)) = meta_map.get(&uri) {
            out.push(SearchTrackItem::from_friend_track(build_track_from_proto(
                &uri, proto,
            )));
        }
    }
    Ok(out)
}

/// Resolves rich metadata for a single canonical `spotify:track:<id>` via `spclient`.
pub async fn lookup_track_by_uri(
    session: &Session,
    raw_uri: &str,
) -> Result<Option<SearchTrackItem>> {
    let Some(canonical) = parse_spotify_track_uri(raw_uri) else {
        return Ok(None);
    };
    let meta = tokio::time::timeout(
        SEARCH_TIMEOUT,
        fetch_items_metadata(session, std::slice::from_ref(&canonical)),
    )
    .await
    .map_err(|_| anyhow!("Track metadata lookup timed out"))??;

    Ok(meta.get(&canonical).and_then(|item| match item {
        ItemMetadata::Track(proto) => Some(SearchTrackItem::from_friend_track(
            build_track_from_proto(&canonical, proto),
        )),
        ItemMetadata::Episode(_) => None,
    }))
}

/// Searches Spotify tracks using the host's active `librespot` session.
///
/// Accepts either a free-text query or a pasted Spotify track URL/URI.
pub async fn search_tracks(
    session: &Session,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchTrackItem>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let limit = if limit == 0 {
        DEFAULT_SEARCH_LIMIT
    } else {
        limit.min(MAX_SEARCH_LIMIT)
    };

    // Direct track URI or open.spotify.com URL: resolve via spclient extended metadata.
    if let Some(canonical_uri) = parse_spotify_track_uri(trimmed) {
        let item = match lookup_track_by_uri(session, &canonical_uri).await {
            Ok(Some(track)) => track,
            _ => SearchTrackItem::minimal_from_uri(&canonical_uri),
        };
        return Ok(vec![item]);
    }

    match search_via_web_api(session, trimmed, limit).await {
        Ok(items) if !items.is_empty() => Ok(items),
        web_res => match search_via_spclient_context(session, trimmed, limit).await {
            Ok(items) if !items.is_empty() => Ok(items),
            Ok(_) => match web_res {
                Ok(empty) => Ok(empty),
                Err(_) => Ok(Vec::new()),
            },
            Err(ctx_err) => match web_res {
                Ok(empty) => Ok(empty),
                Err(web_err) => Err(anyhow!(
                    "Spotify track search failed (web api: {web_err}; spclient: {ctx_err})"
                )),
            },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_spotify_track_uris_and_urls() {
        let id = "4cOdK2wGLETKBW3PvgPWqT";
        let expected = format!("spotify:track:{id}");

        for input in [
            format!("spotify:track:{id}"),
            format!("  spotify:track:{id}  "),
            format!("https://open.spotify.com/track/{id}"),
            format!("https://open.spotify.com/track/{id}?si=abc123def"),
            format!("https://open.spotify.com/intl-de/track/{id}?si=xyz"),
            format!("https://open.spotify.com/embed/track/{id}"),
            format!("https://play.spotify.com/track/{id}"),
            format!("open.spotify.com/track/{id}"),
            format!("<https://open.spotify.com/track/{id}>"),
        ] {
            assert_eq!(
                parse_spotify_track_uri(&input).as_deref(),
                Some(expected.as_str()),
                "input={input:?}"
            );
        }

        for invalid in [
            "",
            "daft punk",
            "spotify:track:short",
            "spotify:album:4cOdK2wGLETKBW3PvgPWqT",
            "https://open.spotify.com/playlist/4cOdK2wGLETKBW3PvgPWqT",
            "https://evil.example/track/4cOdK2wGLETKBW3PvgPWqT",
            "https://open.spotify.com/track/not-valid-id!!",
        ] {
            assert_eq!(parse_spotify_track_uri(invalid), None, "invalid={invalid:?}");
        }
    }

    #[test]
    fn encodes_search_context_query_safely() {
        assert_eq!(
            encode_search_context_query("  never   gonna give "),
            "never+gonna+give"
        );
        assert_eq!(
            encode_search_context_query("beyoncé & jay-z"),
            "beyonc%C3%A9+%26+jay-z"
        );
    }

    #[test]
    fn parses_web_api_search_response() {
        let raw = br#"{
            "tracks": {
                "items": [
                    {
                        "id": "4cOdK2wGLETKBW3PvgPWqT",
                        "uri": "spotify:track:4cOdK2wGLETKBW3PvgPWqT",
                        "name": "Never Gonna Give You Up",
                        "duration_ms": 213573,
                        "explicit": false,
                        "artists": [
                            { "id": "0gxyHStUsqpMadRV0Di1Qt", "uri": "spotify:artist:0gxyHStUsqpMadRV0Di1Qt", "name": "Rick Astley" }
                        ],
                        "album": {
                            "name": "Whenever You Need Somebody",
                            "images": [
                                { "url": "https://i.scdn.co/image/640", "width": 640 },
                                { "url": "https://i.scdn.co/image/300", "width": 300 },
                                { "url": "https://i.scdn.co/image/64", "width": 64 }
                            ]
                        }
                    },
                    null
                ]
            }
        }"#;

        let items = parse_web_api_search_response(raw).expect("parse search");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].uri, "spotify:track:4cOdK2wGLETKBW3PvgPWqT");
        assert_eq!(items[0].name, "Never Gonna Give You Up");
        assert_eq!(items[0].all_artists, "Rick Astley");
        assert_eq!(
            items[0].album_name.as_deref(),
            Some("Whenever You Need Somebody")
        );
        assert_eq!(
            items[0].cover_url.as_deref(),
            Some("https://i.scdn.co/image/300")
        );
        assert_eq!(items[0].duration_ms, Some(213573));
        assert_eq!(items[0].explicit, Some(false));
        assert_eq!(
            items[0].spotify_url,
            "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"
        );
    }
}
