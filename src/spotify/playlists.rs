//! The account's playlists and folders, the rows of a playlist and Liked Songs.
//!
//! Rows are bare: the address of a song, and who added it when. Everything else about the songs
//! is asked for separately, only for the part that is shown.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use http::Method;
use librespot_core::session::Session;
use librespot_protocol::metadata::{Restriction, Track as ProtoTrack};
use serde_json::{Value, json};

use super::blend::{blended_for, is_blend};
use super::extensions::fetch_tunings;
use super::metadata::{
    ItemMetadata, build_episode_from_proto, build_track_from_proto, fetch_items_metadata,
};
use super::models::{FriendTrack, NamedUri, playlist_id_from_uri};
use super::realtime::percent_encode_path_segment;
use super::service::{Payload, ServiceError, send_to_path};
use crate::library::model::{BlendedFor, LibraryEntry, PlaylistCard, Song};

const LIST_PAGE: usize = 500;
const LIKED_PAGE: usize = 300;
/// Ends a list that never gets to its own total.
const MAX_PAGES: usize = 200;
/// Songs asked about in one request.
const SONG_BATCH: usize = 250;
const SONGS_TIMEOUT: Duration = Duration::from_secs(15);

/// A line of a playlist or of Liked Songs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub uri: String,
    pub added_at_ms: Option<i64>,
    /// User id, not a name.
    pub added_by: Option<String>,
    pub row_id: Option<String>,
    /// Only in a blend.
    pub blended_for: Vec<BlendedFor>,
}

/// Playlists and folders in the order of Spotify.
pub async fn fetch_library(session: &Session) -> Result<Vec<LibraryEntry>, ServiceError> {
    let username = session.username();
    let user = percent_encode_path_segment(&username);
    let mut lines = Vec::new();
    for _ in 0..MAX_PAGES {
        let path = format!(
            "/playlist/v2/user/{user}/rootlist?decorate=revision,attributes,length,owner,\
             capabilities,status_code&from={}&length={LIST_PAGE}",
            lines.len()
        );
        let answer = get_json(session, &path).await?;
        let (page, total) = parse_library_page(&answer, &username);
        let done = page.is_empty();
        lines.extend(page);
        if done || lines.len() >= total {
            break;
        }
    }
    Ok(fold(lines))
}

pub async fn fetch_rows(session: &Session, uri: &str) -> Result<Vec<Row>, ServiceError> {
    let id = playlist_id_from_uri(uri)
        .filter(|id| id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .ok_or(ServiceError::NotFound)?;
    let id = id.as_str();
    playlist_rows(|offset| async move {
        let from = if offset == 0 {
            String::new()
        } else {
            format!("&from={offset}&length={LIST_PAGE}")
        };
        let path = format!("/playlist/v2/playlist/{id}?decorate=revision,length{from}");
        get_json(session, &path).await
    })
    .await
}

/// A partial playlist cannot establish that a song is absent. Do not mix pages across revisions.
async fn playlist_rows<F>(fetch: impl Fn(usize) -> F) -> Result<Vec<Row>, ServiceError>
where
    F: Future<Output = Result<Value, ServiceError>>,
{
    let mut rows = Vec::new();
    let mut revision = None;
    for _ in 0..MAX_PAGES {
        let answer = fetch(rows.len()).await?;
        if let Some(id) = answer["revision"].as_str() {
            if revision.as_deref().is_some_and(|first| first != id) {
                return Err(ServiceError::Unreadable(
                    "Playlist changed while loading".into(),
                ));
            }
            revision = Some(id.to_string());
        }
        let page = parse_rows(&answer);
        let total = number(&answer["length"]).and_then(|n| usize::try_from(n).ok());
        let contents = &answer["contents"];
        // The DJ has no list of songs at all. That is not a list with a part missing.
        if rows.is_empty() && revision.is_some() && total.is_none() && contents.is_null() {
            return Ok(rows);
        }
        let next = rows.len() + page.len();
        if contents["items"]
            .as_array()
            .is_some_and(|items| items.len() != page.len())
            || number(&contents["pos"]).is_some_and(|pos| pos != rows.len() as i64)
        {
            break;
        }
        let complete = match total {
            Some(count) => next == count,
            None if contents["truncated"].is_boolean() => contents["truncated"] == false,
            None => break,
        };
        if complete {
            rows.extend(page);
            return Ok(rows);
        }
        if page.is_empty() || total.is_some_and(|count| next > count) {
            break;
        }
        rows.extend(page);
    }
    Err(ServiceError::Unreadable("Incomplete playlist".into()))
}

/// Sync the same collection the library shows. A playback context can omit saved tracks.
pub async fn fetch_liked_track_uris(session: &Session) -> anyhow::Result<Vec<String>> {
    let rows = fetch_liked_rows(session).await?;
    Ok(rows.into_iter().map(|row| row.uri).collect())
}

/// Liked Songs, the latest first.
pub async fn fetch_liked_rows(session: &Session) -> Result<Vec<Row>, ServiceError> {
    liked_rows(|next| async move {
        let body = json!({
            "username": session.username(),
            "set": "collection",
            "limit": LIKED_PAGE,
            "pagination_token": next,
        });
        read_json(
            &send_to_path(
                session,
                Method::POST,
                "/collection/v2/paging",
                Payload::Json(body.to_string().into_bytes()),
            )
            .await?,
        )
    })
    .await
}

/// Only a complete collection may replace the last successful sync.
async fn liked_rows<F>(fetch: impl Fn(String) -> F) -> Result<Vec<Row>, ServiceError>
where
    F: Future<Output = Result<Value, ServiceError>>,
{
    let mut rows = Vec::new();
    let mut next = String::new();
    let mut visited = HashSet::new();
    for _ in 0..MAX_PAGES {
        let answer = fetch(next).await?;
        if !answer["items"].is_array() {
            return Err(ServiceError::Unreadable("Missing Liked Songs items".into()));
        }
        rows.extend(parse_liked_rows(&answer));
        let token = &answer["next_page_token"];
        if token.is_null() || token == "" {
            rows.sort_by_key(|row| std::cmp::Reverse(row.added_at_ms));
            let mut seen = HashSet::new();
            rows.retain(|row| seen.insert(row.uri.clone()));
            return Ok(rows);
        }
        next = token
            .as_str()
            .filter(|token| visited.insert(token.to_string()))
            .ok_or_else(|| ServiceError::Unreadable("Invalid Liked Songs page token".into()))?
            .to_string();
    }
    Err(ServiceError::Unreadable(
        "Too many Liked Songs pages".into(),
    ))
}

/// What is known about songs and episodes. The ones Spotify no longer has are missing.
pub async fn fetch_songs(
    session: &Session,
    uris: &[String],
) -> Result<HashMap<String, Song>, ServiceError> {
    let country = session.country();
    let asked: Vec<String> = uris
        .iter()
        .filter(|uri| uri.starts_with("spotify:track:") || uri.starts_with("spotify:episode:"))
        .cloned()
        .collect();
    let mut songs = HashMap::with_capacity(asked.len());
    for batch in asked.chunks(SONG_BATCH) {
        let (items, tunings) = tokio::join!(
            tokio::time::timeout(SONGS_TIMEOUT, fetch_items_metadata(session, batch)),
            fetch_tunings(session, batch),
        );
        let items = items
            .map_err(|_| ServiceError::NoAnswer("it took too long".to_string()))?
            .map_err(|err| ServiceError::NoAnswer(err.to_string()))?;
        // The list is good without them.
        let mut tunings = tunings.unwrap_or_else(|err| {
            log::warn!("Could not ask Spotify for tempo and key: {err:#}");
            HashMap::new()
        });
        for (uri, item) in items {
            let tuning = tunings.remove(&uri).unwrap_or_default();
            let song = match item {
                ItemMetadata::Track(track) => {
                    let playable = plays_in(&track, &country);
                    song_from(build_track_from_proto(&uri, &track), playable)
                }
                ItemMetadata::Episode(episode) => {
                    song_from(build_episode_from_proto(&uri, &episode), true)
                }
            };
            let song = Song {
                bpm: tuning.bpm,
                key: tuning.key,
                ..song
            };
            songs.insert(uri, song);
        }
    }
    Ok(songs)
}

/// The song of a row: the known one, the one a local file names itself, or an empty shell, so
/// that every row keeps its place.
pub fn song_of_row(row: &Row, known: Option<&Song>) -> Song {
    let mut song = known
        .cloned()
        .or_else(|| local_song(&row.uri))
        .unwrap_or_else(|| Song {
            playable: false,
            ..empty_song(&row.uri)
        });
    song.added_at_ms = row.added_at_ms;
    song.row_id.clone_from(&row.row_id);
    song.blended_for.clone_from(&row.blended_for);
    // Spotify puts the songs into a blend. Whom it names for that says nothing.
    let added_by = row.added_by.as_ref().filter(|_| row.blended_for.is_empty());
    song.added_by = added_by.map(|id| NamedUri {
        uri: format!("spotify:user:{id}"),
        name: String::new(),
    });
    song
}

fn empty_song(uri: &str) -> Song {
    Song {
        uri: uri.to_string(),
        name: String::new(),
        artists: Vec::new(),
        album: None,
        cover_url: None,
        duration_ms: 0,
        explicit: false,
        playable: true,
        spotify_plays: None,
        added_at_ms: None,
        added_by: None,
        row_id: None,
        is_saved: false,
        listeners: Vec::new(),
        blended_for: Vec::new(),
        bpm: None,
        key: None,
    }
}

fn song_from(track: FriendTrack, playable: bool) -> Song {
    Song {
        name: track.name,
        artists: track.artists,
        album: track.album,
        cover_url: track.cover_url,
        duration_ms: track.duration_ms.unwrap_or(0),
        explicit: track.explicit.unwrap_or(false),
        playable,
        ..empty_song(&track.uri)
    }
}

/// `spotify:local:<artist>:<album>:<title>:<seconds>`. Only the app that has the file plays it.
fn local_song(uri: &str) -> Option<Song> {
    let mut parts = uri.strip_prefix("spotify:local:")?.split(':').map(decode);
    let (artist, album, name) = (parts.next()?, parts.next()?, parts.next()?);
    let seconds: i64 = parts.next().and_then(|text| text.parse().ok()).unwrap_or(0);
    let named = |name: String| {
        Some(NamedUri {
            uri: String::new(),
            name,
        })
        .filter(|named| !named.name.is_empty())
    };
    Some(Song {
        name,
        artists: named(artist).into_iter().collect(),
        album: named(album),
        duration_ms: seconds * 1000,
        playable: false,
        ..empty_song(uri)
    })
}

/// Whether a paying account in `country` hears the song. A withheld one with another release of
/// the same recording is played from that.
fn plays_in(track: &ProtoTrack, country: &str) -> bool {
    if country.is_empty() || !track.alternative.is_empty() {
        return true;
    }
    let applies = |rule: &&Restriction| {
        rule.catalogue_str.is_empty() || rule.catalogue_str.iter().any(|name| name == "premium")
    };
    let lists = |countries: &str| {
        countries
            .as_bytes()
            .chunks(2)
            .any(|code| code == country.as_bytes())
    };
    track
        .restriction
        .iter()
        .filter(applies)
        .find_map(|rule| {
            if rule.has_countries_allowed() {
                Some(lists(rule.countries_allowed()))
            } else if rule.has_countries_forbidden() {
                Some(!lists(rule.countries_forbidden()))
            } else {
                None
            }
        })
        .unwrap_or(true)
}

/// The library as Spotify keeps it: one flat list with marks where a folder starts and ends.
#[derive(Debug)]
enum Line {
    Playlist(PlaylistCard),
    FolderStart { id: String, name: String },
    FolderEnd,
    /// Something bside does not show. It counts for the paging all the same.
    Other,
}

fn parse_library_page(answer: &Value, username: &str) -> (Vec<Line>, usize) {
    let contents = &answer["contents"];
    let details = contents["metaItems"].as_array();
    let lines: Vec<Line> = contents["items"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(index, item)| {
            let detail = details.and_then(|details| details.get(index));
            library_line(item, detail.unwrap_or(&Value::Null), username)
        })
        .collect();
    let total = number(&answer["length"])
        .and_then(|length| usize::try_from(length).ok())
        .unwrap_or(lines.len());
    (lines, total)
}

fn library_line(item: &Value, detail: &Value, username: &str) -> Line {
    let uri = item["uri"].as_str().unwrap_or_default();
    if let Some(folder) = uri.strip_prefix("spotify:start-group:") {
        let (id, name) = folder.split_once(':').unwrap_or((folder, ""));
        return Line::FolderStart {
            id: id.to_string(),
            name: decode(name),
        };
    }
    if uri.starts_with("spotify:end-group:") {
        return Line::FolderEnd;
    }
    // Deleted playlists stay in the list of everyone who kept them.
    let gone = number(&detail["statusCode"]).is_some_and(|status| status != 200)
        || detail["attributes"]["deletedByOwner"] == true;
    let Some(id) = playlist_id_from_uri(uri).filter(|_| !gone) else {
        return Line::Other;
    };
    let attributes = &detail["attributes"];
    let owner = detail["ownerUsername"].as_str().filter(|id| !id.is_empty());
    let is_own = owner == Some(username);
    Line::Playlist(PlaylistCard {
        uri: format!("spotify:playlist:{id}"),
        name: attributes["name"].as_str().unwrap_or_default().to_string(),
        image_url: picture(attributes),
        owner: owner.map(|id| NamedUri {
            uri: format!("spotify:user:{id}"),
            name: id.to_string(),
        }),
        total_songs: number(&detail["length"]),
        is_own,
        can_edit: detail["capabilities"]["canEditItems"]
            .as_bool()
            .unwrap_or(is_own),
        added_at_ms: number(&item["attributes"]["timestamp"]).filter(|&ms| ms > 0),
        is_blend: is_blend(attributes["format"].as_str()),
    })
}

fn picture(attributes: &Value) -> Option<String> {
    let sizes = attributes["pictureSize"].as_array()?;
    ["large", "default", "small"].iter().find_map(|size| {
        sizes
            .iter()
            .find(|picture| picture["targetName"] == *size)
            .and_then(|picture| picture["url"].as_str())
            .filter(|url| url.starts_with("https://"))
            .map(str::to_string)
    })
}

/// Puts what stands between the marks into folders. A folder without an end goes to the end of
/// the list, an end without a start is passed over.
fn fold(lines: Vec<Line>) -> Vec<LibraryEntry> {
    let mut root = Vec::new();
    let mut open: Vec<(String, String, Vec<LibraryEntry>)> = Vec::new();
    let close = |open: &mut Vec<(String, String, Vec<LibraryEntry>)>,
                 root: &mut Vec<LibraryEntry>| {
        if let Some((id, name, entries)) = open.pop() {
            let folder = LibraryEntry::Folder { id, name, entries };
            open.last_mut()
                .map_or(&mut *root, |(_, _, entries)| entries)
                .push(folder);
        }
    };
    for line in lines {
        match line {
            Line::Playlist(playlist) => open
                .last_mut()
                .map_or(&mut root, |(_, _, entries)| entries)
                .push(LibraryEntry::Playlist(playlist)),
            Line::FolderStart { id, name } => open.push((id, name, Vec::new())),
            Line::FolderEnd => close(&mut open, &mut root),
            Line::Other => {}
        }
    }
    while !open.is_empty() {
        close(&mut open, &mut root);
    }
    root
}

fn parse_rows(answer: &Value) -> Vec<Row> {
    answer["contents"]["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let attributes = &item["attributes"];
            let text = |key: &str| {
                attributes[key]
                    .as_str()
                    .filter(|text| !text.is_empty())
                    .map(str::to_string)
            };
            Some(Row {
                uri: item["uri"].as_str()?.to_string(),
                added_at_ms: number(&attributes["timestamp"]).filter(|&ms| ms > 0),
                added_by: text("addedBy"),
                row_id: text("itemId"),
                blended_for: blended_for(attributes),
            })
        })
        .collect()
}

fn parse_liked_rows(answer: &Value) -> Vec<Row> {
    answer["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["is_removed"] != true)
        .filter_map(|item| {
            let uri = item["uri"]
                .as_str()
                .filter(|uri| uri.starts_with("spotify:track:"))?;
            Some(Row {
                uri: uri.to_string(),
                added_at_ms: moment_ms(&item["added_at"]),
                added_by: None,
                row_id: None,
                blended_for: Vec::new(),
            })
        })
        .collect()
}

/// 64 bit numbers are written as text in these answers.
fn number(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str().and_then(|text| text.parse().ok()))
}

/// Liked Songs give their moments in seconds, or written out as a date.
fn moment_ms(value: &Value) -> Option<i64> {
    const FIRST_MS: i64 = 100_000_000_000;
    match number(value) {
        Some(moment) if moment >= FIRST_MS => Some(moment),
        Some(moment) => Some(moment * 1000).filter(|&ms| ms > 0),
        None => chrono::DateTime::parse_from_rfc3339(value.as_str()?)
            .ok()
            .map(|date| date.timestamp_millis()),
    }
}

/// Names inside an address are escaped like the fields of a web form.
fn decode(text: &str) -> String {
    let field = format!("n={}", text.replace('&', "%26"));
    url::form_urlencoded::parse(field.as_bytes())
        .next()
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default()
}

pub(super) async fn get_json(session: &Session, path: &str) -> Result<Value, ServiceError> {
    read_json(&send_to_path(session, Method::GET, path, Payload::None).await?)
}

fn read_json(body: &[u8]) -> Result<Value, ServiceError> {
    serde_json::from_slice(body).map_err(|err| ServiceError::Unreadable(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_playlist_check_requires_all_rows_from_one_revision() {
        let first = json!({
            "revision": "A", "length": 2,
            "contents": { "pos": 0, "items": [{ "uri": "spotify:track:a" }] }
        });
        let second = json!({
            "revision": "A", "length": 2,
            "contents": { "pos": 1, "items": [{ "uri": "spotify:track:b" }] }
        });
        let read = async |last: Value| {
            playlist_rows(|offset| {
                let page = if offset == 0 { &first } else { &last };
                std::future::ready(Ok(page.clone()))
            })
            .await
        };
        assert_eq!(
            read(second.clone()).await.unwrap()[1].uri,
            "spotify:track:b"
        );
        let mut changed = second;
        changed["revision"] = json!("B");
        assert!(read(changed).await.is_err());
        assert!(
            read(json!({ "length": 2, "contents": { "items": [] } }))
                .await
                .is_err()
        );
        assert!(read(first.clone()).await.is_err());
        let empty = playlist_rows(async |_| Ok(json!({ "length": 0 }))).await;
        assert!(empty.unwrap().is_empty());
        let dj = playlist_rows(async |_| Ok(json!({ "revision": "A" }))).await;
        assert!(dj.unwrap().is_empty());
        assert!(playlist_rows(async |_| Ok(json!({}))).await.is_err());
        let without_songs = json!({ "revision": "A", "length": 2 });
        assert!(read(without_songs.clone()).await.is_err());
        assert!(playlist_rows(async |_| Ok(without_songs.clone())).await.is_err());
    }

    #[tokio::test]
    async fn liked_songs_include_every_page_once_with_the_latest_addition_first() {
        let rows = liked_rows(async |token: String| match token.as_str() {
            "" => Ok(json!({
                "items": [
                    { "uri": "spotify:track:a", "added_at": 2 },
                    { "uri": "spotify:track:b", "added_at": 1 }
                ],
                "next_page_token": "more"
            })),
            "more" => Ok(json!({ "items": [
                { "uri": "spotify:track:b", "added_at": 3 },
                { "uri": "spotify:track:c", "added_at": 4, "is_removed": true },
                { "uri": "spotify:track:d", "added_at": 5 }
            ] })),
            _ => panic!("unexpected page"),
        })
        .await
        .expect("liked songs");
        let songs: Vec<_> = rows.iter().map(|row| row.uri.as_str()).collect();
        assert_eq!(
            songs,
            ["spotify:track:d", "spotify:track:b", "spotify:track:a"]
        );
    }

    #[tokio::test]
    async fn an_incomplete_collection_is_not_a_successful_sync() {
        let repeated = liked_rows(async |_| {
            Ok(json!({ "items": [{ "uri": "spotify:track:a" }], "next_page_token": "same" }))
        });
        assert!(repeated.await.is_err());
        assert!(liked_rows(async |_| Ok(json!({}))).await.is_err());
        let empty = liked_rows(async |_| Ok(json!({ "items": [] }))).await;
        assert!(empty.unwrap().is_empty());
    }

    fn library(items: Value, details: Value) -> Vec<LibraryEntry> {
        let length = items.as_array().map_or(0, Vec::len);
        let answer = json!({
            "length": length,
            "contents": { "items": items, "metaItems": details },
        });
        let (lines, total) = parse_library_page(&answer, "sam");
        assert_eq!(total, length);
        assert_eq!(lines.len(), length);
        fold(lines)
    }

    fn detail(name: &str, owner: &str) -> Value {
        json!({
            "attributes": {
                "name": name,
                "pictureSize": [
                    { "targetName": "default", "url": "https://i.scdn.co/image/300" },
                    { "targetName": "large", "url": "https://i.scdn.co/image/640" },
                ],
            },
            "length": 12,
            "ownerUsername": owner,
            "capabilities": { "canEditItems": owner == "sam" },
            "statusCode": 200,
        })
    }

    #[test]
    fn folders_hold_what_stands_between_their_marks() {
        let entries = library(
            json!([
                { "uri": "spotify:playlist:one", "attributes": { "timestamp": "1700000000000" } },
                { "uri": "spotify:start-group:aa:Late+night+%26+rain%3A+more" },
                { "uri": "spotify:playlist:two" },
                { "uri": "spotify:start-group:bb:Inner" },
                { "uri": "spotify:playlist:three" },
                { "uri": "spotify:end-group:bb" },
                { "uri": "spotify:end-group:aa" },
                { "uri": "spotify:playlist:four" },
            ]),
            json!([
                detail("One", "sam"),
                {},
                detail("Two", "ines"),
                {},
                detail("Three", "sam"),
                {},
                {},
                detail("Four", "sam"),
            ]),
        );

        let [
            LibraryEntry::Playlist(one),
            LibraryEntry::Folder { id, name, entries: inside },
            LibraryEntry::Playlist(four),
        ] = entries.as_slice()
        else {
            panic!("unexpected order: {entries:?}");
        };
        assert_eq!(one.uri, "spotify:playlist:one");
        assert_eq!(one.added_at_ms, Some(1_700_000_000_000));
        assert_eq!(one.image_url.as_deref(), Some("https://i.scdn.co/image/640"));
        assert_eq!(one.total_songs, Some(12));
        assert!(one.is_own && one.can_edit);
        assert_eq!((id.as_str(), name.as_str()), ("aa", "Late night & rain: more"));
        assert_eq!(four.name, "Four");

        let [LibraryEntry::Playlist(two), LibraryEntry::Folder { name, entries: inner, .. }] =
            inside.as_slice()
        else {
            panic!("unexpected folder: {inside:?}");
        };
        assert!(!two.is_own && !two.can_edit);
        assert_eq!((name.as_str(), inner.len()), ("Inner", 1));

        let mut all = Vec::new();
        LibraryEntry::playlists(&entries, &mut all);
        let names: Vec<&str> = all.iter().map(|playlist| playlist.name.as_str()).collect();
        assert_eq!(names, ["One", "Two", "Three", "Four"]);
    }

    #[test]
    fn deleted_playlists_and_unfinished_folders_do_no_harm() {
        let mut gone = detail("Gone", "ines");
        gone["statusCode"] = json!(404);
        let entries = library(
            json!([
                { "uri": "spotify:end-group:zz" },
                { "uri": "spotify:playlist:gone" },
                { "uri": "spotify:start-group:aa:Open" },
                { "uri": "spotify:playlist:one" },
            ]),
            json!([{}, gone, {}, detail("One", "sam")]),
        );
        assert_eq!(entries.len(), 1);
        assert!(matches!(&entries[0], LibraryEntry::Folder { entries, .. } if entries.len() == 1));
    }

    #[test]
    fn rows_tell_who_added_what_and_when() {
        let rows = parse_rows(&json!({ "contents": { "items": [
            {
                "uri": "spotify:track:a",
                "attributes": { "addedBy": "ines", "timestamp": "1700000000000", "itemId": "q80=" },
            },
            { "uri": "spotify:track:b" },
        ] } }));
        assert_eq!(rows[0].added_by.as_deref(), Some("ines"));
        assert_eq!(rows[0].added_at_ms, Some(1_700_000_000_000));
        assert_eq!(rows[0].row_id.as_deref(), Some("q80="));
        assert_eq!((&rows[1].added_by, rows[1].added_at_ms), (&None, None));

        let liked = parse_liked_rows(&json!({ "items": [
            { "uri": "spotify:track:a", "added_at": "1700000000" },
            { "uri": "spotify:track:b", "added_at": 1_600_000_000, "is_removed": true },
            { "uri": "spotify:album:c", "added_at": 1_600_000_000 },
            { "uri": "spotify:track:d", "added_at": "2023-11-14T22:13:20Z" },
        ] }));
        assert_eq!(liked.len(), 2);
        assert_eq!(liked[0].added_at_ms, Some(1_700_000_000_000));
        assert_eq!(liked[1].added_at_ms, Some(1_700_000_000_000));
    }

    #[test]
    fn a_row_keeps_its_place_whatever_is_known_about_it() {
        let row = |uri: &str| Row {
            uri: uri.to_string(),
            added_at_ms: Some(5),
            added_by: Some("ines".to_string()),
            row_id: None,
            blended_for: Vec::new(),
        };
        let gone = song_of_row(&row("spotify:track:gone"), None);
        assert!(!gone.playable && gone.name.is_empty());
        assert_eq!(gone.added_at_ms, Some(5));
        assert_eq!(gone.added_by.expect("someone").uri, "spotify:user:ines");

        let file = song_of_row(&row("spotify:local:Some+Band::Demo%3A+one:187"), None);
        assert_eq!(file.name, "Demo: one");
        assert_eq!(file.artists[0].name, "Some Band");
        assert_eq!((file.album, file.duration_ms), (None, 187_000));
    }

    #[test]
    fn a_song_can_be_withheld_from_a_country() {
        let rule = |allowed: Option<&str>, forbidden: Option<&str>| {
            let mut rule = Restriction::new();
            rule.catalogue_str.push("premium".to_string());
            if let Some(countries) = allowed {
                rule.set_countries_allowed(countries.to_string());
            }
            if let Some(countries) = forbidden {
                rule.set_countries_forbidden(countries.to_string());
            }
            ProtoTrack {
                restriction: vec![rule],
                ..Default::default()
            }
        };
        assert!(plays_in(&ProtoTrack::new(), "NL"));
        assert!(plays_in(&rule(Some("DENLFR"), None), "NL"));
        // "EN" only shows up across two codes.
        assert!(!plays_in(&rule(Some("DENLFR"), None), "EN"));
        assert!(!plays_in(&rule(None, Some("USNL")), "NL"));
        assert!(plays_in(&rule(None, Some("USNL")), "DE"));

        let mut other_release = rule(Some(""), None);
        other_release.alternative.push(ProtoTrack::new());
        assert!(plays_in(&other_release, "NL"));
    }
}
