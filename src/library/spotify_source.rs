//! The library of the connected Spotify account.

use std::collections::HashMap;
use std::sync::Arc;

use librespot_core::session::Session;

use super::model::{
    AlbumCard, AlbumDetails, ArtistDetails, Blend, LIKED_SONGS_URI, LibraryEntry, MixMode, Page,
    PlaylistCard, PlaylistDetails, ReleaseGroup, Saved, SearchKind, SearchResults, Song,
};
use super::{Answer, LibraryError, LibrarySource};
use crate::listen_along::BoxFuture;
use crate::spotify::catalog::{self, PlaylistLooks};
use crate::spotify::playlists::{self, Row};
use crate::spotify::{Tuning, blend, changes, fetch_user_profile};
use crate::web::PlayerHub;

pub struct SpotifySource {
    player: Arc<PlayerHub>,
}

impl SpotifySource {
    pub fn new(player: Arc<PlayerHub>) -> Self {
        Self { player }
    }

    async fn session(&self) -> Result<Session, LibraryError> {
        self.player
            .active_session()
            .await
            .ok_or(LibraryError::NotConnected)
    }
}

impl LibrarySource for SpotifySource {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async {
            let session = self.player.active_session().await?;
            Some(session.username()).filter(|name| !name.is_empty())
        })
    }

    fn entries(&self) -> Answer<'_, Vec<LibraryEntry>> {
        Box::pin(async { Ok(playlists::fetch_library(&self.session().await?).await?) })
    }

    fn looks(&self) -> Answer<'_, PlaylistLooks> {
        Box::pin(async { Ok(catalog::playlist_looks(&self.session().await?).await?) })
    }

    fn saved(&self) -> Answer<'_, Saved> {
        Box::pin(async { Ok(catalog::saved(&self.session().await?).await?) })
    }

    fn made_for_you(&self) -> Answer<'_, Vec<PlaylistCard>> {
        Box::pin(async { Ok(catalog::made_for_you(&self.session().await?).await?) })
    }

    fn new_releases(&self) -> Answer<'_, Vec<AlbumCard>> {
        Box::pin(async { Ok(catalog::new_releases(&self.session().await?).await?) })
    }

    fn radio_tracks(&self, station: String) -> Answer<'_, Vec<String>> {
        Box::pin(async move {
            Ok(crate::spotify::radio::tracks(&self.session().await?, &station).await?)
        })
    }

    fn playlist(&self, uri: String) -> Answer<'_, PlaylistDetails> {
        Box::pin(async move { Ok(catalog::playlist(&self.session().await?, &uri).await?) })
    }

    fn rows(&self, uri: String) -> Answer<'_, Vec<Row>> {
        Box::pin(async move {
            let session = self.session().await?;
            let rows = if uri == LIKED_SONGS_URI {
                playlists::fetch_liked_rows(&session).await?
            } else {
                playlists::fetch_rows(&session, &uri).await?
            };
            Ok(rows)
        })
    }

    fn songs(&self, uris: Vec<String>) -> Answer<'_, HashMap<String, Song>> {
        Box::pin(async move { Ok(playlists::fetch_songs(&self.session().await?, &uris).await?) })
    }

    fn tunings(&self, uris: Vec<String>) -> Answer<'_, HashMap<String, Tuning>> {
        Box::pin(async move {
            Ok(playlists::fetch_song_tunings(&self.session().await?, &uris).await?)
        })
    }

    fn blend(&self, uri: String) -> Answer<'_, Blend> {
        Box::pin(async move { Ok(blend::blend(&self.session().await?, &uri).await?) })
    }

    fn curated(&self, uris: Vec<String>) -> Answer<'_, Vec<String>> {
        Box::pin(async move { Ok(catalog::curated(&self.session().await?, &uris).await?) })
    }

    fn artist(&self, uri: String) -> Answer<'_, ArtistDetails> {
        Box::pin(async move { Ok(catalog::artist(&self.session().await?, &uri).await?) })
    }

    fn releases(
        &self,
        artist_uri: String,
        group: ReleaseGroup,
        offset: usize,
        limit: usize,
    ) -> Answer<'_, Page<AlbumCard>> {
        Box::pin(async move {
            let session = self.session().await?;
            Ok(catalog::releases(&session, &artist_uri, group, offset, limit).await?)
        })
    }

    fn podcasts(&self, list: super::model::PodcastList, offset: usize) -> Answer<'_, super::model::Podcasts> {
        Box::pin(async move {
            Ok(crate::spotify::podcasts::fetch(&self.session().await?, list, offset).await?)
        })
    }

    fn album(&self, uri: String) -> Answer<'_, AlbumDetails> {
        Box::pin(async move { Ok(catalog::album(&self.session().await?, &uri).await?) })
    }

    fn search(
        &self,
        text: String,
        kind: SearchKind,
        offset: usize,
        limit: usize,
    ) -> Answer<'_, SearchResults> {
        Box::pin(async move {
            let session = self.session().await?;
            Ok(catalog::search(&session, &text, kind, offset, limit).await?)
        })
    }

    fn person_name(&self, user_uri: String) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            let session = self.player.active_session().await?;
            let profile = fetch_user_profile(&session, &user_uri).await.ok()?;
            Some(profile.user_name)
        })
    }

    fn save_songs(&self, uris: Vec<String>, saved: bool) -> Answer<'_, ()> {
        Box::pin(
            async move { Ok(changes::save_songs(&self.session().await?, &uris, saved).await?) },
        )
    }

    fn keep(&self, uri: String, kept: bool) -> Answer<'_, ()> {
        Box::pin(async move { Ok(changes::keep(&self.session().await?, &uri, kept).await?) })
    }

    fn holding(&self, song_uri: String) -> Answer<'_, Vec<String>> {
        Box::pin(async move { Ok(catalog::holding(&self.session().await?, &song_uri).await?) })
    }

    fn create_playlist(&self, name: String) -> Answer<'_, PlaylistCard> {
        Box::pin(async move { Ok(changes::create_playlist(&self.session().await?, &name).await?) })
    }

    fn rename_playlist(&self, uri: String, name: String) -> Answer<'_, ()> {
        Box::pin(
            async move { Ok(changes::rename_playlist(&self.session().await?, &uri, &name).await?) },
        )
    }

    fn mix_playlist(&self, uri: String, is_mixed: bool, mode: MixMode) -> Answer<'_, ()> {
        Box::pin(async move {
            Ok(changes::mix_playlist(&self.session().await?, &uri, is_mixed, mode).await?)
        })
    }

    fn delete_playlist(&self, uri: String) -> Answer<'_, ()> {
        Box::pin(async move { Ok(changes::delete_playlist(&self.session().await?, &uri).await?) })
    }

    fn add_songs(&self, uri: String, songs: Vec<String>) -> Answer<'_, ()> {
        Box::pin(async move { Ok(changes::add_songs(&self.session().await?, &uri, &songs).await?) })
    }

    fn remove_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()> {
        Box::pin(
            async move { Ok(changes::remove_rows(&self.session().await?, &uri, &rows).await?) },
        )
    }

    fn move_row(&self, uri: String, row: Row, before: Option<Row>) -> Answer<'_, ()> {
        Box::pin(async move {
            let session = self.session().await?;
            Ok(changes::move_row(&session, &uri, &row, before.as_ref()).await?)
        })
    }

    fn arrange_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()> {
        Box::pin(
            async move { Ok(changes::arrange_rows(&self.session().await?, &uri, &rows).await?) },
        )
    }
}
