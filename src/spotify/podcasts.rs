//! Podcasts and episodes via Spotify's internal Pathfinder GraphQL API, avoiding the heavily
//! rate-limited public Web API (`api.spotify.com/v1`) shared across librespot sessions.

use librespot_core::session::Session;

use super::catalog;
use super::service::ServiceError;
use crate::library::model::{PodcastList, Podcasts};

pub(super) async fn keep(session: &Session, uri: &str, kept: bool) -> Result<(), ServiceError> {
    catalog::keep_in_library(session, uri, kept).await
}

pub(crate) async fn fetch(
    session: &Session,
    list: PodcastList,
    offset: usize,
) -> Result<Podcasts, ServiceError> {
    match list {
        PodcastList::Shows => catalog::followed_shows(session, offset).await,
        PodcastList::Episodes => catalog::saved_episodes(session, offset).await,
        PodcastList::Show(uri) => catalog::podcast_show_page(session, &uri, offset).await,
        PodcastList::Search(q) => catalog::search_podcasts(session, &q, offset, 10).await,
    }
}
