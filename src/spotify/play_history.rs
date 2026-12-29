//! The signed-in account's own play history: which song started when, newest first.
//!
//! This is the list behind "Recently played" in Spotify's own apps. The public Web API has a
//! similar endpoint, but it answers "429 Too Many Requests" to the client id bside signs in
//! with, so the history is read from the same internal service the desktop app uses. It needs
//! no extra permission: the session's usual login token is enough.
//!
//! An entry carries the song and the moment it **started**. How long it was heard, whether it
//! was skipped and which playlist it came from are not in there.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use bytes::Bytes;
use http::header::{AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, HeaderName};
use http::{Method, Request};
use librespot_core::session::Session;
use protobuf::rt::WireType;
use protobuf::{CodedInputStream, CodedOutputStream};

use super::models::FriendTrack;
use super::metadata::{
    ItemMetadata, build_episode_from_proto, build_track_from_proto, fetch_items_metadata_checked,
};

const LIST_ENDPOINT: &str =
    "/herodotus/spotify.resumption.v1.ResumePointRevisionService/ListResumePointRevisions";
const PLAY_HISTORY_URI: &str = "spotify:list:play-history:v1";
/// What the desktop app asks for at once.
const PAGE_SIZE: i32 = 500;
/// Songs whose names are asked for in one request.
const TRACK_BATCH: usize = 100;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// One entry of the account's play history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryPlay {
    pub uri: String,
    pub started_at_ms: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HistoryPage {
    pub plays: Vec<HistoryPlay>,
    /// Token of the page with older plays, if there is one.
    pub next_page: Option<String>,
}

/// Reads one page of the signed-in account's play history, the newest page without a token.
pub async fn fetch_play_history_page(
    session: &Session,
    page_token: Option<&str>,
) -> Result<HistoryPage> {
    let body = encode_page_request(page_token)?;
    let answer = tokio::time::timeout(REQUEST_TIMEOUT, post_protobuf(session, LIST_ENDPOINT, body))
        .await
        .map_err(|_| anyhow!("Spotify did not answer the play history request in time"))??;
    parse_page(&answer).context("Could not read Spotify's play history")
}

/// Result of looking up track details for a page of history entries.
#[derive(Debug, Default)]
pub struct FetchedHistoryTracks {
    pub tracks: HashMap<String, FriendTrack>,
    /// True if any batch had transient errors (429/5xx/401/403), missing extension arrays, or
    /// malformed protobufs, so callers should defer advancing the sync cursor until a retry.
    pub incomplete: bool,
    /// True if any batch hit an explicit `429 Too Many Requests` response.
    pub rate_limited: bool,
}

/// Names, artists, covers and lengths for history entries. Definitive missing items (`204`/`404`/
/// `410`) are omitted; transient failures are surfaced via `incomplete = true`.
pub async fn fetch_history_tracks_checked(
    session: &Session,
    uris: &[String],
) -> Result<FetchedHistoryTracks> {
    let mut out = FetchedHistoryTracks {
        tracks: HashMap::with_capacity(uris.len()),
        incomplete: false,
        rate_limited: false,
    };
    for batch in uris.chunks(TRACK_BATCH) {
        let outcome =
            tokio::time::timeout(REQUEST_TIMEOUT, fetch_items_metadata_checked(session, batch))
                .await
                .map_err(|_| anyhow!("Spotify did not answer the song details request in time"))??;
        if outcome.incomplete {
            out.incomplete = true;
        }
        if outcome.rate_limited {
            out.rate_limited = true;
        }
        for (uri, item) in outcome.items {
            let track = match item {
                ItemMetadata::Track(track) => build_track_from_proto(&uri, &track),
                ItemMetadata::Episode(episode) => build_episode_from_proto(&uri, &episode),
            };
            out.tracks.insert(uri, track);
        }
        if outcome.rate_limited {
            // Stop sending remaining metadata chunks into an active 429 rate limit.
            break;
        }
    }
    Ok(out)
}

/// Names, artists, covers and lengths for history entries. Songs Spotify no longer knows are
/// missing from the result.
pub async fn fetch_history_tracks(
    session: &Session,
    uris: &[String],
) -> Result<HashMap<String, FriendTrack>> {
    Ok(fetch_history_tracks_checked(session, uris).await?.tracks)
}

/// `SpClient::request` would add query parameters these services do not know, so the signed
/// request is put together here.
pub(super) async fn post_protobuf(session: &Session, endpoint: &str, body: Vec<u8>) -> Result<Bytes> {
    let token = session.login5().auth_token().await?;
    let base_url = session.spclient().base_url().await?;
    let mut request = Request::builder()
        .method(Method::POST)
        .uri(format!("{base_url}{endpoint}"))
        .header(CONTENT_TYPE, "application/x-protobuf")
        .header(CONTENT_LENGTH, body.len())
        .header(
            AUTHORIZATION,
            format!("{} {}", token.token_type, token.access_token),
        );
    if let Ok(client_token) = session.spclient().client_token().await {
        request = request.header(HeaderName::from_static("client-token"), client_token);
    }
    let answer = session
        .http_client()
        .request_body(request.body(Bytes::from(body))?)
        .await?;
    Ok(answer)
}

/// `ListResumePointRevisionsRequest { uri = 2, page_size = 3, page_token = 4 }`. The account is
/// taken from the login token.
fn encode_page_request(page_token: Option<&str>) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    {
        let mut out = CodedOutputStream::vec(&mut body);
        out.write_string(2, PLAY_HISTORY_URI)?;
        out.write_int32(3, PAGE_SIZE)?;
        if let Some(token) = page_token {
            out.write_string(4, token)?;
        }
        out.flush()?;
    }
    Ok(body)
}

/// `ListResumePointRevisionsResponse { revisions = 1, next_page_token = 2 }`.
fn parse_page(body: &[u8]) -> Result<HistoryPage> {
    let mut page = HistoryPage::default();
    read_fields(body, |field, value| {
        match (field, value) {
            (1, Value::Bytes(revision)) => page.plays.extend(parse_revision(&revision)?),
            (2, Value::Bytes(token)) if !token.is_empty() => {
                page.next_page = Some(String::from_utf8(token)?);
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(page)
}

/// `ResumePointRevision { snapshot = 2 { item_uri = 6 }, create_time = 3 }`. The creation time
/// is the moment the song became the current one. `None` for adverts and local files.
fn parse_revision(bytes: &[u8]) -> Result<Option<HistoryPlay>> {
    let mut uri = None;
    let mut started_at_ms = None;
    read_fields(bytes, |field, value| {
        match (field, value) {
            (2, Value::Bytes(snapshot)) => read_fields(&snapshot, |field, value| {
                if let (6, Value::Bytes(item)) = (field, value) {
                    uri = Some(String::from_utf8(item)?);
                }
                Ok(())
            })?,
            (3, Value::Bytes(time)) => started_at_ms = parse_timestamp_ms(&time)?,
            _ => {}
        }
        Ok(())
    })?;

    let uri = uri.filter(|uri: &String| {
        uri.starts_with("spotify:track:") || uri.starts_with("spotify:episode:")
    });
    Ok(uri
        .zip(started_at_ms)
        .map(|(uri, started_at_ms)| HistoryPlay { uri, started_at_ms }))
}

/// `google.protobuf.Timestamp { seconds = 1, nanos = 2 }`.
fn parse_timestamp_ms(bytes: &[u8]) -> Result<Option<i64>> {
    let (mut seconds, mut nanos) = (0i64, 0i64);
    read_fields(bytes, |field, value| {
        match (field, value) {
            (1, Value::Varint(value)) => seconds = value as i64,
            (2, Value::Varint(value)) => nanos = value as i64,
            _ => {}
        }
        Ok(())
    })?;
    Ok(seconds
        .checked_mul(1000)
        .map(|ms| ms.saturating_add(nanos / 1_000_000))
        .filter(|&ms| ms > 0))
}

pub(super) enum Value {
    Varint(u64),
    Double(f64),
    Bytes(Vec<u8>),
}

/// Walks the fields of one protobuf message, passing over the kinds nothing here uses.
pub(super) fn read_fields(
    bytes: &[u8],
    mut each: impl FnMut(u32, Value) -> Result<()>,
) -> Result<()> {
    let mut input = CodedInputStream::from_bytes(bytes);
    while let Some(tag) = input.read_raw_tag_or_eof()? {
        let field = tag >> 3;
        match WireType::new(tag & 7) {
            Some(WireType::Varint) => each(field, Value::Varint(input.read_raw_varint64()?))?,
            Some(WireType::Fixed64) => each(field, Value::Double(input.read_double()?))?,
            Some(WireType::LengthDelimited) => each(field, Value::Bytes(input.read_bytes()?))?,
            Some(other) => input.skip_field(other)?,
            None => bail!("not a protobuf message"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(write: impl FnOnce(&mut CodedOutputStream) -> protobuf::Result<()>) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut out = CodedOutputStream::vec(&mut bytes);
            write(&mut out).expect("write field");
            out.flush().expect("flush message");
        }
        bytes
    }

    fn timestamp(ms: i64) -> Vec<u8> {
        message(|out| {
            out.write_int64(1, ms / 1000)?;
            out.write_int32(2, (ms % 1000) as i32 * 1_000_000)
        })
    }

    /// A `ResumePointRevision` as Spotify answers it: id, {list, item}, created, updated.
    fn revision(uri: &str, created_ms: i64) -> Vec<u8> {
        let snapshot = message(|out| {
            out.write_string(1, "spotify:list:play-history:v1")?;
            out.write_string(6, uri)
        });
        message(|out| {
            out.write_string(1, "0b8a2e1c-7f0e-4a57-9d8e-0f1f6f3a9c11")?;
            out.write_bytes(2, &snapshot)?;
            out.write_bytes(3, &timestamp(created_ms))?;
            out.write_bytes(4, &timestamp(created_ms + 850))
        })
    }

    fn page(revisions: &[Vec<u8>], next: Option<&str>) -> Vec<u8> {
        message(|out| {
            for revision in revisions {
                out.write_bytes(1, revision)?;
            }
            match next {
                Some(token) => out.write_string(2, token),
                None => Ok(()),
            }
        })
    }

    fn play(uri: &str, started_at_ms: i64) -> HistoryPlay {
        HistoryPlay {
            uri: uri.to_string(),
            started_at_ms,
        }
    }

    #[test]
    fn a_page_gives_songs_with_the_moment_they_started() {
        let body = page(
            &[
                revision("spotify:track:b", 1_790_000_200_123),
                revision("spotify:track:a", 1_790_000_000_000),
            ],
            Some("500"),
        );

        assert_eq!(
            parse_page(&body).expect("parse page"),
            HistoryPage {
                plays: vec![
                    play("spotify:track:b", 1_790_000_200_123),
                    play("spotify:track:a", 1_790_000_000_000),
                ],
                next_page: Some("500".to_string()),
            }
        );
    }

    #[test]
    fn podcasts_count_and_adverts_do_not() {
        let body = page(
            &[
                revision("spotify:ad:000000012c603a6600000020316a17a1", 1_790_000_300_000),
                revision("spotify:episode:e", 1_790_000_200_000),
                revision("spotify:local:Artist:Album:Song:200", 1_790_000_100_000),
            ],
            None,
        );

        let parsed = parse_page(&body).expect("parse page");
        assert_eq!(parsed.plays, vec![play("spotify:episode:e", 1_790_000_200_000)]);
        assert_eq!(parsed.next_page, None);
    }

    #[test]
    fn an_entry_without_a_time_is_left_out_instead_of_getting_a_made_up_one() {
        let undated = message(|out| {
            let snapshot = message(|out| out.write_string(6, "spotify:track:undated"));
            out.write_bytes(2, &snapshot)
        });
        let body = page(&[undated, revision("spotify:track:a", 1_790_000_000_000)], None);

        assert_eq!(
            parse_page(&body).expect("parse page").plays,
            vec![play("spotify:track:a", 1_790_000_000_000)]
        );
    }

    #[test]
    fn unknown_fields_do_not_break_the_page() {
        let mut entry = revision("spotify:track:a", 1_790_000_000_000);
        entry.extend(message(|out| {
            out.write_int64(9, 42)?;
            out.write_double(10, 0.5)?;
            out.write_string(11, "new")
        }));

        assert_eq!(parse_page(&page(&[entry], None)).expect("parse page").plays.len(), 1);
    }

    #[test]
    fn an_account_without_history_is_an_empty_page() {
        assert_eq!(parse_page(&[]).expect("parse page"), HistoryPage::default());
    }

    #[test]
    fn a_broken_answer_is_an_error() {
        assert!(parse_page(b"<html>Too many requests</html>").is_err());
        let cut = page(&[revision("spotify:track:a", 1_790_000_000_000)], None);
        assert!(parse_page(&cut[..cut.len() - 5]).is_err());
    }

    #[test]
    fn the_request_names_the_history_list_and_the_page() {
        let first = message(|out| {
            out.write_string(2, "spotify:list:play-history:v1")?;
            out.write_int32(3, 500)
        });
        let second = message(|out| {
            out.write_string(2, "spotify:list:play-history:v1")?;
            out.write_int32(3, 500)?;
            out.write_string(4, "500")
        });

        assert_eq!(encode_page_request(None).expect("encode"), first);
        assert_eq!(encode_page_request(Some("500")).expect("encode"), second);
    }
}
