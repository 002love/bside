//! The library of the connected Spotify account.

use std::collections::HashMap;
use std::sync::Arc;

use librespot_core::session::Session;

use super::model::{
    AlbumCard, AlbumDetails, ArtistDetails, LIKED_SONGS_URI, Library, Page, PlaylistDetails,
    ReleaseGroup, Saved, SearchKind, SearchResults, Song,
};
use super::{Answer, LibraryError, LibrarySource, complete_library};
use crate::listen_along::BoxFuture;
use crate::spotify::catalog::{self, PlaylistLooks};
use crate::spotify::playlists::{self, Row};
use crate::spotify::{ServiceError, fetch_user_profile};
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

    fn library(&self) -> Answer<'_, Library> {
        Box::pin(async {
            let session = self.session().await?;
            let (entries, looks) = tokio::join!(
                playlists::fetch_library(&session),
                catalog::playlist_looks(&session)
            );
            let looks = match looks {
                Ok(looks) => looks,
                Err(err @ ServiceError::Busy(_)) => return Err(err.into()),
                // Without the looks some covers and names are missing, which is no reason to show
                // nothing at all.
                Err(err) => {
                    log::warn!("Could not read the covers of the playlists: {err}");
                    PlaylistLooks::default()
                }
            };
            Ok(complete_library(entries?, looks))
        })
    }

    fn saved(&self) -> Answer<'_, Saved> {
        Box::pin(async { Ok(catalog::saved(&self.session().await?).await?) })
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
}
