//! Artist genre lookup.
//!
//! Spotify dropped `genre` from the `Artist` metadata protobuf (field 9 is `reserved` in
//! `metadata.proto`), so genres are only available from the public Web API artist objects.
//! Requests use the session's login5 bearer token, so no extra OAuth app is required.

use std::collections::HashSet;
use std::fmt;
use std::time::Duration;

use anyhow::{Result, anyhow};
use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, HeaderValue};
use http::{Method, Request};
use librespot_core::{Error as LibrespotError, error::ErrorKind, session::Session};
use serde::Deserialize;

const WEB_API_ARTISTS_URL: &str = "https://api.spotify.com/v1/artists";
/// Web API maximum for `GET /v1/artists?ids=`.
pub const ARTIST_BATCH_LIMIT: usize = 50;
/// librespot sleeps through `Retry-After` internally; never let one request stall the worker.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
/// Per-artist fallback is much more expensive, so cap it per call.
const SINGLE_FALLBACK_LIMIT: usize = 25;

/// Genres for one artist as reported by Spotify (possibly empty: many artists have none).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtistGenres {
    pub artist_uri: String,
    pub artist_name: Option<String>,
    pub genres: Vec<String>,
}

#[derive(Debug, Default)]
pub struct GenreFetchResult {
    /// Artists Spotify returned (genres may be empty).
    pub found: Vec<ArtistGenres>,
    /// Artist URIs Spotify does not know (null entry / 404).
    pub missing: Vec<String>,
}

/// Why a genre request failed, so the sync worker can choose how long to back off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GenreFetchErrorKind {
    RateLimited,
    Unauthorized,
    /// 403: the Web API refused the lookup for this session.
    Forbidden,
    /// 404: unknown artist, or the endpoint itself is gone.
    NotFound,
    /// 400: Spotify rejected the request (e.g. a malformed id).
    BadRequest,
    Other,
}

impl GenreFetchErrorKind {
    /// Errors that suggest the endpoint (not the network) is refusing us.
    pub fn is_endpoint_refusal(self) -> bool {
        matches!(self, Self::Forbidden | Self::NotFound | Self::BadRequest)
    }
}

#[derive(Debug)]
pub struct GenreFetchError {
    pub kind: GenreFetchErrorKind,
    pub message: String,
}

impl fmt::Display for GenreFetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "artist genre fetch failed ({:?}): {}",
            self.kind, self.message
        )
    }
}

impl std::error::Error for GenreFetchError {}

#[derive(Debug, Deserialize)]
struct ArtistsEnvelope {
    #[serde(default)]
    artists: Vec<Option<WebApiArtist>>,
}

#[derive(Debug, Deserialize)]
struct WebApiArtist {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    uri: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    genres: Vec<String>,
}

/// Spotify ids are 22-character base62 strings; anything else would 400 the whole batch.
fn artist_id_from_uri(uri: &str) -> Option<&str> {
    uri.strip_prefix("spotify:artist:")
        .filter(|id| id.len() == 22 && id.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// Lowercases, trims, and de-duplicates genre labels while preserving Spotify's order.
pub fn normalize_genres<I, S>(genres: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for g in genres {
        let norm = g.as_ref().trim().to_lowercase();
        if !norm.is_empty() && seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    out
}

fn into_artist_genres(artist: WebApiArtist) -> Option<ArtistGenres> {
    let artist_uri = artist
        .uri
        .filter(|u| u.starts_with("spotify:artist:"))
        .or_else(|| artist.id.map(|id| format!("spotify:artist:{id}")))?;
    Some(ArtistGenres {
        artist_uri,
        artist_name: artist.name.filter(|n| !n.trim().is_empty()),
        genres: normalize_genres(artist.genres),
    })
}

/// Parses a `GET /v1/artists?ids=` body; `requested` are the URIs in request order, used to
/// attribute `null` entries to unknown artists.
pub(crate) fn parse_artists_batch(raw: &[u8], requested: &[String]) -> Result<GenreFetchResult> {
    let envelope: ArtistsEnvelope = serde_json::from_slice(raw)
        .map_err(|e| anyhow!("Invalid Web API artists response: {e}"))?;

    let mut result = GenreFetchResult::default();
    let mut answered: HashSet<String> = HashSet::new();
    for (idx, entry) in envelope.artists.into_iter().enumerate() {
        match entry.and_then(into_artist_genres) {
            Some(found) => {
                answered.insert(found.artist_uri.clone());
                result.found.push(found);
            }
            None => {
                if let Some(uri) = requested.get(idx) {
                    answered.insert(uri.clone());
                    result.missing.push(uri.clone());
                }
            }
        }
    }
    // Anything Spotify silently dropped is treated as unknown too.
    for uri in requested {
        if !answered.contains(uri) {
            result.missing.push(uri.clone());
        }
    }
    Ok(result)
}

fn classify(err: &LibrespotError) -> GenreFetchErrorKind {
    match err.kind {
        ErrorKind::ResourceExhausted => GenreFetchErrorKind::RateLimited,
        ErrorKind::Unauthenticated => GenreFetchErrorKind::Unauthorized,
        ErrorKind::PermissionDenied => GenreFetchErrorKind::Forbidden,
        ErrorKind::NotFound => GenreFetchErrorKind::NotFound,
        ErrorKind::InvalidArgument => GenreFetchErrorKind::BadRequest,
        _ => GenreFetchErrorKind::Other,
    }
}

async fn web_api_get(session: &Session, url: &str) -> Result<Bytes, GenreFetchError> {
    let token = session
        .login5()
        .auth_token()
        .await
        .map_err(|e| GenreFetchError {
            kind: GenreFetchErrorKind::Unauthorized,
            message: format!("Failed to obtain login5 auth token: {e}"),
        })?;
    let auth = HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token))
        .map_err(|e| GenreFetchError {
            kind: GenreFetchErrorKind::Unauthorized,
            message: format!("Invalid auth header: {e}"),
        })?;

    let request = Request::builder()
        .method(Method::GET)
        .uri(url)
        .header(ACCEPT, HeaderValue::from_static("application/json"))
        .header(AUTHORIZATION, auth)
        .body(Bytes::new())
        .map_err(|e| GenreFetchError {
            kind: GenreFetchErrorKind::Other,
            message: format!("Failed to build request: {e}"),
        })?;

    match tokio::time::timeout(REQUEST_TIMEOUT, session.http_client().request_body(request)).await {
        Ok(Ok(body)) => Ok(body),
        Ok(Err(e)) => Err(GenreFetchError {
            kind: classify(&e),
            message: e.to_string(),
        }),
        Err(_) => Err(GenreFetchError {
            kind: GenreFetchErrorKind::RateLimited,
            message: format!(
                "No response within {}s (likely waiting out a Retry-After)",
                REQUEST_TIMEOUT.as_secs()
            ),
        }),
    }
}

async fn fetch_single_artist(
    session: &Session,
    uri: &str,
    result: &mut GenreFetchResult,
) -> Result<(), GenreFetchError> {
    let Some(id) = artist_id_from_uri(uri) else {
        result.missing.push(uri.to_string());
        return Ok(());
    };
    match web_api_get(session, &format!("{WEB_API_ARTISTS_URL}/{id}")).await {
        Ok(raw) => {
            match serde_json::from_slice::<WebApiArtist>(&raw)
                .ok()
                .and_then(into_artist_genres)
            {
                Some(found) => result.found.push(found),
                None => result.missing.push(uri.to_string()),
            }
            Ok(())
        }
        // Unknown or malformed artist: record it so it doesn't block the queue. A 403 is
        // returned as an error instead, since it means lookups are refused, not that the
        // artist doesn't exist.
        Err(e)
            if matches!(
                e.kind,
                GenreFetchErrorKind::NotFound | GenreFetchErrorKind::BadRequest
            ) =>
        {
            result.missing.push(uri.to_string());
            Ok(())
        }
        Err(e) => Err(e),
    }
}

/// Fetches genres for up to [`ARTIST_BATCH_LIMIT`] artists per request.
///
/// Falls back to per-artist lookups when the batch endpoint is refused, and stops early on
/// rate limits or auth failures, returning whatever was resolved before the error together
/// with the error itself.
pub async fn fetch_artist_genres(
    session: &Session,
    artist_uris: &[String],
) -> (GenreFetchResult, Option<GenreFetchError>) {
    let mut result = GenreFetchResult::default();
    let mut valid: Vec<String> = Vec::with_capacity(artist_uris.len());
    let mut seen = HashSet::new();
    for uri in artist_uris {
        if !seen.insert(uri.as_str()) {
            continue;
        }
        if artist_id_from_uri(uri).is_some() {
            valid.push(uri.clone());
        } else {
            result.missing.push(uri.clone());
        }
    }

    let mut single_budget = SINGLE_FALLBACK_LIMIT;
    for chunk in valid.chunks(ARTIST_BATCH_LIMIT) {
        let ids: Vec<&str> = chunk.iter().filter_map(|u| artist_id_from_uri(u)).collect();
        let url = format!("{WEB_API_ARTISTS_URL}?ids={}", ids.join(","));
        match web_api_get(session, &url).await {
            Ok(raw) => match parse_artists_batch(&raw, chunk) {
                Ok(parsed) => {
                    result.found.extend(parsed.found);
                    result.missing.extend(parsed.missing);
                }
                Err(e) => {
                    return (
                        result,
                        Some(GenreFetchError {
                            kind: GenreFetchErrorKind::Other,
                            message: e.to_string(),
                        }),
                    );
                }
            },
            Err(e) if e.kind.is_endpoint_refusal() => {
                // Batch endpoint refused (403/404/400): degrade to single-artist lookups.
                for uri in chunk {
                    if single_budget == 0 {
                        return (result, Some(e));
                    }
                    single_budget -= 1;
                    if let Err(single_err) = fetch_single_artist(session, uri, &mut result).await {
                        return (result, Some(single_err));
                    }
                }
            }
            Err(e) => return (result, Some(e)),
        }
    }

    (result, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_dedupes_genres() {
        assert_eq!(
            normalize_genres(["Russian Hip Hop", " russian hip hop ", "", "Rap"]),
            vec!["russian hip hop".to_string(), "rap".to_string()]
        );
    }

    #[test]
    fn parses_batch_with_null_entries_and_missing_tail() {
        let requested = vec![
            "spotify:artist:aaa".to_string(),
            "spotify:artist:bbb".to_string(),
            "spotify:artist:ccc".to_string(),
        ];
        let raw = br#"{"artists":[
            {"id":"aaa","uri":"spotify:artist:aaa","name":"A","genres":["Indie Pop","indie pop","dream pop"]},
            null
        ]}"#;
        let parsed = parse_artists_batch(raw, &requested).unwrap();
        assert_eq!(parsed.found.len(), 1);
        assert_eq!(parsed.found[0].artist_uri, "spotify:artist:aaa");
        assert_eq!(parsed.found[0].artist_name.as_deref(), Some("A"));
        assert_eq!(
            parsed.found[0].genres,
            vec!["indie pop".to_string(), "dream pop".to_string()]
        );
        assert_eq!(
            parsed.missing,
            vec![
                "spotify:artist:bbb".to_string(),
                "spotify:artist:ccc".to_string()
            ]
        );
    }

    #[test]
    fn rejects_non_artist_ids() {
        assert_eq!(
            artist_id_from_uri("spotify:artist:4Z8W4fKeB5YxbusRsdQVPb"),
            Some("4Z8W4fKeB5YxbusRsdQVPb")
        );
        assert_eq!(artist_id_from_uri("spotify:show:abc"), None);
        assert_eq!(artist_id_from_uri("spotify:artist:a,b"), None);
        assert_eq!(artist_id_from_uri("spotify:artist:abc"), None);
        assert_eq!(artist_id_from_uri("spotify:artist:"), None);
    }
}
