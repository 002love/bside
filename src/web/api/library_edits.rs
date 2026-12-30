//! Changes in the library: Liked Songs, own playlists, folders and pins.

use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::player::tell_player;
use super::query::run_db_read;
use crate::library::model::PlaylistCard;
use crate::library::{Added, LibraryView, NewPlaylist};
use crate::web::error::{ApiError, library_error_response};
use crate::web::router::AppState;

const MAX_ASKED: usize = 200;
/// The other changes of the library wait for as long.
const PLAYER_FOLLOWS_IN: Duration = Duration::from_secs(5);

type Answer<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

#[derive(Debug, Deserialize)]
pub(in crate::web) struct LikedQuery {
    /// Addresses of songs, with commas between them.
    #[serde(default)]
    uris: String,
}

impl LikedQuery {
    fn uris(&self) -> Vec<String> {
        let uris = self.uris.split(',').map(str::trim);
        uris.filter(|uri| !uri.is_empty())
            .take(MAX_ASKED)
            .map(str::to_string)
            .collect()
    }
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct LikedAnswer {
    /// The ones of them in Liked Songs.
    saved: Vec<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct HeldAnswer {
    /// The ones of them in a playlist of one's own. Ones that are only in Liked Songs may be there
    /// too, but `LikedAnswer` knows better.
    held: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SaveSongs {
    uris: Vec<String>,
    saved: bool,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct Keep {
    /// The address of an album, of an artist or of a playlist of somebody.
    uri: String,
    kept: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct KeepAnswer {
    /// Only for a playlist.
    library: Option<LibraryView>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SongQuery {
    uri: String,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct Holding {
    /// Addresses of the own playlists with the song in them.
    playlists: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct CreatePlaylist {
    name: String,
    folder: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct RenamePlaylist {
    uri: String,
    name: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct MixPlaylist {
    uri: String,
    mixed: bool,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OnePlaylist {
    uri: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct AddSongs {
    uri: String,
    songs: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct RemoveSong {
    uri: String,
    song_uri: String,
    /// Without one, every copy of the song goes.
    row_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct SongsLeft {
    total_songs: usize,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ArrangeSongs {
    uri: String,
    /// The order on which this change was based, including duplicate tracks as separate rows.
    expected: Vec<String>,
    /// All rows, in the order they are to have.
    row_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct MoveSong {
    uri: String,
    row_id: String,
    before_row_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct CreateFolder {
    name: String,
    before: Option<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct NewFolder {
    id: String,
    library: LibraryView,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct RenameFolder {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OneFolder {
    id: String,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct MoveEntry {
    /// The address of a playlist or the id of a folder. So is `before`.
    item: String,
    folder: Option<String>,
    before: Option<String>,
    #[serde(default)]
    unpin: bool,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct Pin {
    uri: String,
    before: Option<String>,
    /// What the page knows about a playlist that Spotify does not show.
    name: Option<String>,
    image_url: Option<String>,
}

/// Which of some songs are in Liked Songs, for songs that come from somewhere else.
pub(in crate::web) async fn api_liked(
    State(state): State<AppState>,
    Query(query): Query<LikedQuery>,
) -> Answer<LikedAnswer> {
    let library = state.library;
    let saved = run_db_read(state.readers, move |db| {
        let uris = query.uris();
        let liked = library.liked_among(db, &uris)?;
        Ok(uris.into_iter().filter(|uri| liked.contains(uri)).collect())
    })
    .await?;
    Ok(Json(LikedAnswer { saved }))
}

/// Which of some songs already have a place in the library. Spotify is asked for this, so it comes
/// later than Liked Songs, which bside knows itself.
pub(in crate::web) async fn api_held(
    State(state): State<AppState>,
    Query(query): Query<LikedQuery>,
) -> Answer<HeldAnswer> {
    let held = state.library.held_songs(query.uris()).await;
    let held = held.map_err(library_error_response)?;
    Ok(Json(HeldAnswer { held }))
}

pub(in crate::web) async fn api_save_songs(
    State(state): State<AppState>,
    Json(body): Json<SaveSongs>,
) -> Answer<LikedAnswer> {
    let saved = state
        .library
        .save_songs(body.uris.clone(), body.saved)
        .await;
    saved.map_err(library_error_response)?;
    let notifications = state.live.notifications();
    notifications.note_liked(&body.uris, body.saved);
    Ok(Json(LikedAnswer {
        saved: if body.saved { body.uris } else { Vec::new() },
    }))
}

pub(in crate::web) async fn api_keep(
    State(state): State<AppState>,
    Json(body): Json<Keep>,
) -> Answer<KeepAnswer> {
    let library = state.library.keep(&body.uri, body.kept).await;
    let library = library.map_err(library_error_response)?;
    Ok(Json(KeepAnswer { library }))
}

pub(in crate::web) async fn api_holding(
    State(state): State<AppState>,
    Query(query): Query<SongQuery>,
) -> Answer<Holding> {
    let playlists = state.library.holding(query.uri.trim()).await;
    let playlists = playlists.map_err(library_error_response)?;
    Ok(Json(Holding { playlists }))
}

pub(in crate::web) async fn api_create_playlist(
    State(state): State<AppState>,
    Json(body): Json<CreatePlaylist>,
) -> Answer<NewPlaylist> {
    let folder = body.folder.as_deref();
    let new = state.library.create_playlist(&body.name, folder).await;
    new.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_rename_playlist(
    State(state): State<AppState>,
    Json(body): Json<RenamePlaylist>,
) -> Answer<LibraryView> {
    let library = state.library.rename_playlist(&body.uri, &body.name).await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_mix_playlist(
    State(state): State<AppState>,
    Json(MixPlaylist { uri, mixed }): Json<MixPlaylist>,
) -> Answer<Value> {
    let done = state.library.mix_playlist(&uri, mixed).await;
    done.map_err(library_error_response)?;
    // In a Jam of somebody else, their player decides. Mix itself is switched whatever ours says.
    if !state.jam.is_member() && state.player.follows_library() {
        let following = state.player.follow_mix(&uri, mixed);
        let problem = match tokio::time::timeout(PLAYER_FOLLOWS_IN, following).await {
            Ok(done) => done.err().map(|err| err.to_string()),
            Err(_) => Some("it did not answer".to_string()),
        };
        if let Some(problem) = problem {
            log::warn!("The player only follows Mix the next time the playlist starts: {problem}");
        }
    }
    Ok(Json(json!({ "ok": true })))
}

pub(in crate::web) async fn api_delete_playlist(
    State(state): State<AppState>,
    Json(body): Json<OnePlaylist>,
) -> Answer<LibraryView> {
    let library = state.library.delete_playlist(&body.uri).await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_add_songs(
    State(state): State<AppState>,
    Json(body): Json<AddSongs>,
) -> Answer<Added> {
    let added = state.library.add_songs(&body.uri, body.songs.clone()).await;
    let added = added.map_err(library_error_response)?;
    tell_player(&state, &body.uri, &body.songs, false).await;
    Ok(Json(added))
}

pub(in crate::web) async fn api_remove_song(
    State(state): State<AppState>,
    Json(body): Json<RemoveSong>,
) -> Answer<SongsLeft> {
    let row_id = body.row_id.as_deref();
    state.player.before_removal(&body.uri, &body.song_uri).await;
    let left = state
        .library
        .remove_song(&body.uri, &body.song_uri, row_id)
        .await;
    let total_songs = left.map_err(library_error_response)?;
    tell_player(&state, &body.uri, &[], false).await;
    Ok(Json(SongsLeft { total_songs }))
}

pub(in crate::web) async fn api_move_song(
    State(state): State<AppState>,
    Json(body): Json<MoveSong>,
) -> Answer<Value> {
    let before = body.before_row_id.as_deref();
    let moved = state
        .library
        .move_song(&body.uri, &body.row_id, before)
        .await;
    moved.map_err(library_error_response)?;
    tell_player(&state, &body.uri, &[], false).await;
    Ok(Json(json!({ "ok": true })))
}

pub(in crate::web) async fn api_arrange_songs(
    State(state): State<AppState>,
    Json(body): Json<ArrangeSongs>,
) -> Answer<Value> {
    let arranged = state.library.arrange_songs(&body.uri, &body.expected, &body.row_ids).await;
    arranged.map_err(library_error_response)?;
    // In a Jam of somebody else, their player decides.
    if !state.jam.is_member() && state.player.follows_library() {
        match state.player.load_new_order(&body.uri).await {
            Ok(true) => return Ok(Json(json!({ "ok": true }))),
            Ok(false) => {}
            Err(err) => log::warn!("The player did not load the playlist in its new order: {err}"),
        }
    }
    // Whatever order it plays in, this is the one somebody wants.
    tell_player(&state, &body.uri, &[], true).await;
    Ok(Json(json!({ "ok": true })))
}

pub(in crate::web) async fn api_create_folder(
    State(state): State<AppState>,
    Json(body): Json<CreateFolder>,
) -> Answer<NewFolder> {
    let new = state
        .library
        .create_folder(&body.name, body.before.as_deref())
        .await;
    let (id, library) = new.map_err(library_error_response)?;
    Ok(Json(NewFolder { id, library }))
}

pub(in crate::web) async fn api_rename_folder(
    State(state): State<AppState>,
    Json(body): Json<RenameFolder>,
) -> Answer<LibraryView> {
    let library = state.library.rename_folder(&body.id, &body.name).await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_delete_folder(
    State(state): State<AppState>,
    Json(body): Json<OneFolder>,
) -> Answer<LibraryView> {
    let library = state.library.delete_folder(&body.id).await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_move_entry(
    State(state): State<AppState>,
    Json(body): Json<MoveEntry>,
) -> Answer<LibraryView> {
    let (folder, before) = (body.folder.as_deref(), body.before.as_deref());
    let library = state
        .library
        .move_entry(&body.item, folder, before, body.unpin)
        .await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_pin(
    State(state): State<AppState>,
    Json(body): Json<Pin>,
) -> Answer<LibraryView> {
    let uri = body.uri;
    let fallback = body
        .name
        .filter(|name| !name.trim().is_empty())
        .map(|name| PlaylistCard {
            uri: uri.clone(),
            name,
            image_url: body.image_url,
            owner: None,
            total_songs: None,
            is_own: false,
            can_edit: false,
            added_at_ms: None,
            is_blend: false,
        });
    let library = state
        .library
        .pin(&uri, fallback, body.before.as_deref())
        .await;
    library.map(Json).map_err(library_error_response)
}

pub(in crate::web) async fn api_unpin(
    State(state): State<AppState>,
    Json(body): Json<OnePlaylist>,
) -> Answer<LibraryView> {
    let library = state.library.unpin(&body.uri).await;
    library.map(Json).map_err(library_error_response)
}
