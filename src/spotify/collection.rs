//! The signed-in account's own Liked Songs, resolved through Spotify's
//! context-resolve endpoint (the same path librespot uses to play the collection).

use std::collections::{HashSet, VecDeque};

use anyhow::{Result, bail};
use librespot_core::session::Session;
use serde::Deserialize;

/// Upper bound on follow-up page requests for one sync, so a server-side paging loop
/// can never spin forever.
const MAX_PAGE_FETCHES: usize = 200;

#[derive(Debug, Default, Deserialize)]
struct JsonContextTrack {
    #[serde(default)]
    uri: String,
}

#[derive(Debug, Default, Deserialize)]
struct JsonContextPage {
    #[serde(default)]
    tracks: Vec<JsonContextTrack>,
    #[serde(default, alias = "nextPageUrl")]
    next_page_url: Option<String>,
}

fn is_track_uri(uri: &str) -> bool {
    uri.starts_with("spotify:track:")
}

fn non_empty(url: Option<String>) -> Option<String> {
    url.filter(|u| !u.trim().is_empty())
}

/// Parses one context page returned by `get_next_page` (JSON) into its track URIs and
/// the URL of the following page, if any.
pub(crate) fn parse_context_page_json(bytes: &[u8]) -> Result<(Vec<String>, Option<String>)> {
    let page: JsonContextPage = serde_json::from_slice(bytes)?;
    let uris = page
        .tracks
        .into_iter()
        .map(|t| t.uri)
        .filter(|uri| is_track_uri(uri))
        .collect();
    Ok((uris, non_empty(page.next_page_url)))
}

/// Fetches every track URI in the signed-in account's Liked Songs.
pub async fn fetch_liked_track_uris(session: &Session) -> Result<Vec<String>> {
    let context_uri = format!("spotify:user:{}:collection", session.username());
    let context = session.spclient().get_context(&context_uri).await?;

    let mut seen = HashSet::new();
    let mut uris = Vec::new();
    let mut push = |uri: &str| {
        if is_track_uri(uri) && seen.insert(uri.to_string()) {
            uris.push(uri.to_string());
        }
    };

    let mut pending: VecDeque<String> = VecDeque::new();
    for page in &context.pages {
        for track in &page.tracks {
            push(track.uri());
        }
        if page.tracks.is_empty()
            && let Some(url) = non_empty(page.page_url.clone())
        {
            pending.push_back(url);
        }
        if let Some(url) = non_empty(page.next_page_url.clone()) {
            pending.push_back(url);
        }
    }

    let mut visited = HashSet::new();
    while let Some(url) = pending.pop_front() {
        if !visited.insert(url.clone()) {
            continue;
        }
        if visited.len() > MAX_PAGE_FETCHES {
            bail!("Liked Songs has more than {MAX_PAGE_FETCHES} pages; keeping the previous set");
        }
        let bytes = session.spclient().get_next_page(&url).await?;
        let (page_uris, next) = parse_context_page_json(&bytes)?;
        for uri in &page_uris {
            push(uri);
        }
        if let Some(next) = next {
            pending.push_back(next);
        }
    }

    Ok(uris)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_context_page_json_reads_tracks_and_next() {
        let body = br#"{
            "tracks": [
                {"uri": "spotify:track:a", "uid": "1"},
                {"uri": "spotify:episode:x"},
                {"uri": "spotify:track:b"}
            ],
            "next_page_url": "hm://context-resolve/v1/next"
        }"#;
        let (uris, next) = parse_context_page_json(body).expect("parse");
        assert_eq!(
            uris,
            vec!["spotify:track:a".to_string(), "spotify:track:b".to_string()]
        );
        assert_eq!(next.as_deref(), Some("hm://context-resolve/v1/next"));
    }

    #[test]
    fn parse_context_page_json_accepts_camel_case_and_missing_fields() {
        let (uris, next) = parse_context_page_json(
            br#"{"tracks":[{"uri":"spotify:track:c"}],"nextPageUrl":"hm://n"}"#,
        )
        .expect("parse camel");
        assert_eq!(uris, vec!["spotify:track:c".to_string()]);
        assert_eq!(next.as_deref(), Some("hm://n"));

        let (uris, next) = parse_context_page_json(b"{}").expect("parse empty");
        assert!(uris.is_empty());
        assert_eq!(next, None);

        let (_, next) = parse_context_page_json(br#"{"next_page_url":""}"#).expect("parse blank");
        assert_eq!(next, None);
    }

    #[test]
    fn parse_context_page_json_rejects_garbage() {
        assert!(parse_context_page_json(b"<html>").is_err());
    }
}
