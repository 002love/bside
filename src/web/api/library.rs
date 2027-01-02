//! The library, search, and the pages of artists, albums and playlists.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, Uri};
use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::query::{JsonResponse, cached_json_scoped, run_db_read};
use crate::db::{FriendsSong, ListenedTo, Listener};
use crate::library::LibraryView;
use crate::library::model::{
    AlbumCard, AlbumDetails, ArtistDetails, Blend, LIKED_SONGS_URI, NamedUri, Page, PlaylistDetails,
    ReleaseGroup, Saved, SearchHit, SearchKind, SearchResults, Song,
};
use crate::web::embed::resolve_own_user_uri;
use crate::web::error::{ApiError, library_error_response};
use crate::web::router::AppState;

const MAX_SONGS: usize = 500;
const MAX_CARDS: usize = 50;
const SEARCH_CARDS: usize = 10;
const FRIENDS_SONGS: usize = 12;
const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

type Failed = (StatusCode, Json<ApiError>);

/// Who listens to what a page is about. The account itself is apart from its friends.
#[derive(Debug, Default, Serialize)]
pub(in crate::web) struct People {
    friends: Vec<Listener>,
    own: Option<Listener>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct WithPeople<T> {
    #[serde(flatten)]
    details: T,
    people: People,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ThingQuery {
    uri: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SongsQuery {
    uri: String,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ReleasesQuery {
    uri: String,
    group: ReleaseGroup,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SearchQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    kind: SearchKind,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

pub(in crate::web) async fn api_library(
    State(state): State<AppState>,
) -> Result<Json<LibraryView>, Failed> {
    let library = state.library.library().await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_library_saved(
    State(state): State<AppState>,
) -> Result<Json<Saved>, Failed> {
    let saved = state.library.saved().await.map_err(library_error_response)?;
    Ok(Json((*saved).clone()))
}

pub(in crate::web) async fn api_discovery(
    State(state): State<AppState>,
) -> Result<Json<crate::library::Discovery>, Failed> {
    state
        .library
        .discovery()
        .await
        .map(Json)
        .map_err(library_error_response)
}

#[derive(Debug, Deserialize)]
#[serde(tag = "list", rename_all = "snake_case")]
pub(in crate::web) enum PodcastQuery {
    Shows,
    Episodes,
    Show { uri: String },
    Search { q: String },
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct PodcastRequest {
    #[serde(default)]
    offset: usize,
    #[serde(flatten)]
    query: PodcastQuery,
}

pub(in crate::web) async fn api_podcasts(
    State(state): State<AppState>,
    Query(query): Query<PodcastRequest>,
) -> Result<Json<crate::library::model::Podcasts>, Failed> {
    use crate::library::model::PodcastList;
    let list = match query.query {
        PodcastQuery::Shows => PodcastList::Shows,
        PodcastQuery::Episodes => PodcastList::Episodes,
        PodcastQuery::Show { uri } => PodcastList::Show(uri),
        PodcastQuery::Search { q } => PodcastList::Search(q),
    };
    state.library.podcasts(list, query.offset).await.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_radio(
    State(state): State<AppState>,
    Query(query): Query<ThingQuery>,
) -> Result<Json<crate::library::model::Radio>, Failed> {
    let mut radio = state.library.radio(query.uri.trim()).await.map_err(library_error_response)?;
    complete_songs(&state, radio.songs.iter_mut().collect()).await?;
    Ok(Json(radio))
}

pub(in crate::web) async fn api_playlist(
    State(state): State<AppState>,
    Query(query): Query<ThingQuery>,
) -> Result<Json<WithPeople<PlaylistDetails>>, Failed> {
    let uri = query.uri.trim();
    let (details, people) = tokio::join!(
        state.library.playlist(uri),
        listeners(&state, ListenedTo::Playlist, uri)
    );
    Ok(Json(WithPeople {
        details: details.map_err(library_error_response)?,
        people: people?,
    }))
}

pub(in crate::web) async fn api_playlist_songs(
    State(state): State<AppState>,
    Query(query): Query<SongsQuery>,
) -> Result<Json<Page<Song>>, Failed> {
    let limit = query.limit.unwrap_or(100).clamp(1, MAX_SONGS);
    let uri = query.uri.trim();
    let mut page = state
        .library
        .playlist_songs(uri, query.offset, limit)
        .await
        .map_err(library_error_response)?;
    complete_songs(&state, page.items.iter_mut().collect()).await?;
    if uri == LIKED_SONGS_URI {
        for song in &mut page.items {
            song.is_saved = true;
        }
    }
    Ok(Json(page))
}

/// Apart from the playlist: the page does not wait for it, and is fine without it.
pub(in crate::web) async fn api_playlist_blend(
    State(state): State<AppState>,
    Query(query): Query<ThingQuery>,
) -> Result<Json<Blend>, Failed> {
    let blend = state.library.blend(query.uri.trim()).await;
    blend.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_artist(
    State(state): State<AppState>,
    Query(query): Query<ThingQuery>,
) -> Result<Json<WithPeople<ArtistDetails>>, Failed> {
    let uri = query.uri.trim();
    let (details, people) = tokio::join!(
        state.library.artist(uri),
        listeners(&state, ListenedTo::Artist, uri)
    );
    let mut details = details.map_err(library_error_response)?;
    complete_songs(&state, details.popular.iter_mut().collect()).await?;
    Ok(Json(WithPeople {
        details,
        people: people?,
    }))
}

pub(in crate::web) async fn api_artist_releases(
    State(state): State<AppState>,
    Query(query): Query<ReleasesQuery>,
) -> Result<Json<Page<AlbumCard>>, Failed> {
    let limit = query.limit.unwrap_or(MAX_CARDS).clamp(1, MAX_CARDS);
    let page = state
        .library
        .releases(query.uri.trim(), query.group, query.offset, limit)
        .await;
    page.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_album(
    State(state): State<AppState>,
    Query(query): Query<ThingQuery>,
) -> Result<Json<WithPeople<AlbumDetails>>, Failed> {
    let uri = query.uri.trim();
    let (details, people) = tokio::join!(
        state.library.album(uri),
        listeners(&state, ListenedTo::Album, uri)
    );
    let mut details = details.map_err(library_error_response)?;
    complete_songs(&state, details.songs.iter_mut().collect()).await?;
    Ok(Json(WithPeople {
        details,
        people: people?,
    }))
}

pub(in crate::web) async fn api_search(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<SearchResults>, Failed> {
    let limit = query.limit.unwrap_or(SEARCH_CARDS).clamp(1, MAX_CARDS);
    let mut results = state
        .library
        .search(&query.q, query.kind, query.offset, limit)
        .await
        .map_err(library_error_response)?;
    let top = match &mut results.top {
        Some(SearchHit::Song(song)) => Some(&mut **song),
        _ => None,
    };
    let songs = results.songs.items.iter_mut().chain(top).collect();
    complete_songs(&state, songs).await?;
    Ok(Json(results))
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct FriendsSongsQuery {
    limit: Option<usize>,
}

/// What friends played in the last seven days and the account did not.
pub(in crate::web) async fn api_friends_songs(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<FriendsSongsQuery>,
) -> JsonResponse {
    let limit = query.limit.unwrap_or(FRIENDS_SONGS).clamp(1, MAX_CARDS);
    let own_uri = resolve_own_user_uri(&state).await;
    let since_ms = Utc::now().timestamp_millis() - WEEK_MS;
    let library = state.library.clone();
    let scope = own_uri.clone();
    cached_json_scoped(
        state.readers,
        uri,
        &headers,
        scope.as_deref(),
        move |db| {
            let songs = db.query_friends_songs(since_ms, own_uri.as_deref(), limit)?;
            let uris: Vec<String> = songs.iter().map(|song| song.uri.clone()).collect();
            let saved = library.liked_among(db, &uris)?;
            let items: Vec<Song> = songs
                .into_iter()
                .map(|song| {
                    let is_saved = saved.contains(&song.uri);
                    as_library_song(song, is_saved)
                })
                .collect();
            Ok(Page {
                offset: 0,
                total: items.len(),
                items,
            })
        },
    )
    .await
}

fn as_library_song(song: FriendsSong, is_saved: bool) -> Song {
    // The archive has an address only for the first artist, and one text with all of them. Names
    // have commas in them, so the rest stays together.
    let rest = song
        .artists
        .strip_prefix(&song.artist_name)
        .and_then(|rest| rest.strip_prefix(", "));
    let mut artists = vec![NamedUri {
        uri: song.artist_uri.unwrap_or_default(),
        name: song.artist_name.clone(),
    }];
    artists.extend(rest.map(|rest| NamedUri {
        uri: String::new(),
        name: rest.to_string(),
    }));
    Song {
        uri: song.uri,
        name: song.name,
        artists,
        album: song.album_name.map(|name| NamedUri {
            uri: song.album_uri.unwrap_or_default(),
            name,
        }),
        cover_url: song.cover_url,
        duration_ms: song.duration_ms,
        explicit: song.explicit,
        playable: true,
        spotify_plays: None,
        added_at_ms: None,
        added_by: None,
        row_id: None,
        is_saved,
        listeners: song.listeners,
        blended_for: Vec::new(),
        bpm: None,
        key: None,
    }
}

async fn listeners(state: &AppState, of: ListenedTo, uri: &str) -> Result<People, Failed> {
    if uri == LIKED_SONGS_URI {
        return Ok(People::default());
    }
    let asked = uri.to_string();
    let mut friends = run_db_read(state.readers.clone(), move |db| {
        db.query_listeners(of, &asked)
    })
    .await?;
    let own_uri = resolve_own_user_uri(state).await;
    let own = own_uri.and_then(|own| {
        let place = friends.iter().position(|person| person.user_uri == own)?;
        Some(friends.remove(place))
    });
    Ok(People { friends, own })
}

/// Says which friends play each song, and which songs the account likes.
async fn complete_songs(state: &AppState, songs: Vec<&mut Song>) -> Result<(), Failed> {
    if songs.is_empty() {
        return Ok(());
    }
    let own_uri = resolve_own_user_uri(state).await;
    let uris: Vec<String> = songs.iter().map(|song| song.uri.clone()).collect();
    let library = state.library.clone();
    let (listeners, saved): (HashMap<String, Vec<String>>, HashSet<String>) =
        run_db_read(state.readers.clone(), move |db| {
            Ok((db.query_song_listeners(&uris)?, library.liked_among(db, &uris)?))
        })
        .await?;
    for song in songs {
        // The same song can be in the list more than once.
        if let Some(people) = listeners.get(&song.uri) {
            song.listeners = people
                .iter()
                .filter(|person| own_uri.as_ref() != Some(person))
                .cloned()
                .collect();
        }
        song.is_saved |= saved.contains(&song.uri);
    }
    Ok(())
}
