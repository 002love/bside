//! Search, artists, albums and the head of a playlist, asked the way Spotify's web player asks.
//!
//! The questions themselves are kept at Spotify, a request only names one by its hash. If Spotify
//! ever drops one of them the answer is `ServiceError::Outdated`, and the hash of the current web
//! player has to be taken over.

use std::collections::{HashSet, VecDeque};
use std::pin::pin;
use std::time::Duration;

use anyhow::anyhow;
use futures_util::future::try_join_all;
use http::Method;
use librespot_core::session::Session;
use serde_json::{Value, json};

use super::blend::is_blend;
use super::extensions::fetch_playlist_mix;
use super::metadata::{ItemMetadata, build_episode_from_proto, fetch_items_metadata};
use super::models::{NamedUri, SPOTIFY_DJ_PLAYLIST_ID};
use super::service::{Payload, ServiceError, send};
use crate::library::model::{
    AlbumCard, AlbumDetails, AlbumKind, ArtistCard, ArtistDetails, Collaborator, Episode, MixMode,
    Page, PlaylistCard, PlaylistDetails, Podcasts, ReleaseGroup, Saved, SearchHit, SearchKind,
    SearchResults, Show, Song,
};

const ENDPOINT: &str = "https://api-partner.spotify.com/pathfinder/v2/query";
/// How much longer than for the page itself to wait for whether a playlist is mixed.
const MIX_GRACE: Duration = Duration::from_millis(1_500);

type Question = (&'static str, &'static str);

const SEARCH_ALL: Question = (
    "searchDesktop",
    "dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc",
);
const SEARCH_SONGS: Question = (
    "searchTracks",
    "b02683192a98dde7966b5e6655a79eeb62713eab703eda9902c932818dd52751",
);
const SEARCH_ARTISTS: Question = (
    "searchArtists",
    "7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d",
);
const SEARCH_ALBUMS: Question = (
    "searchAlbums",
    "202cb3305e31e5a0767ba7925f28bd728cf8f8b0217e6da43909056071cd70e9",
);
const SEARCH_PLAYLISTS: Question = (
    "searchPlaylists",
    "d520014e748f9ea44f7707d8df1819867ac1205e8b7f3e28f22fe5fc858921b1",
);
const ARTIST: Question = (
    "queryArtistOverview",
    "eafb1620d783ece118e72fbfede2b0064483e029d3c1aafafa1c2de0e25a89e7",
);
const RELEASES_HASH: &str = "5e07d323febb57b4a56a42abbf781490e58764aa45feb6e3dc0591564fc56599";
const ALBUM: Question = (
    "getAlbum",
    "0b6ce3511e1b02e4a40fa95440f992acbe85080eb308af9194322d708fc1914f",
);
const PLAYLIST: Question = (
    "fetchPlaylist",
    "5c94045b048151be305a86df3e5c339309cbe07082e2f7975dbf14b055b06e6b",
);
const PLAYLIST_CONTENTS: Question = (
    "fetchPlaylistContents",
    "5c94045b048151be305a86df3e5c339309cbe07082e2f7975dbf14b055b06e6b",
);
const SHOW_METADATA: Question = (
    "queryShowMetadataV2",
    "7bf63b90dd8f0390e0973bf9ad40ee340732153ee45d942d251183aaa35d4714",
);
const SHOW_EPISODES: Question = (
    "queryPodcastEpisodes",
    "3539d746cf882f3909660de40b4ef472b3f5893a0761d617c282541de5d412c5",
);
const IN_LIBRARY: Question = (
    "areEntitiesInLibrary",
    "134337999233cc6fdd6b1e6dbf94841409f04a946c5c7b744b09ba0dfe5a85ed",
);
const ADD_TO_LIBRARY: Question = (
    "addToLibrary",
    "896ebcb47815681340860d121cb5d494e157e2a78d3950385cd54e0393c67148",
);
const REMOVE_FROM_LIBRARY: Question = (
    "removeFromLibrary",
    "896ebcb47815681340860d121cb5d494e157e2a78d3950385cd54e0393c67148",
);
/// Spotify's built-in pseudo-playlist for Your Episodes (saved podcast episodes).
const YOUR_EPISODES_URI: &str = "spotify:playlist:37i9dQZF1FgnTBfUlzkeKt";
/// Maximum URIs per `areEntitiesInLibrary` call.
const IN_LIBRARY_BATCH: usize = 50;
const PODCASTS_PAGE: usize = 30;
const BROWSE: Question = (
    "browsePage",
    "b59fec47e2f28e739e0932e3213132c4feea2d7b0c931872d7d636e83f9d4796",
);
const WHATS_NEW: Question = (
    "queryWhatsNewFeed",
    "d889c8c936ab192af8ced595427f5ba2acdf63478fdc0a181c8d477f8322630e",
);
const LIBRARY: Question = (
    "libraryV3",
    "83c39c86ce0bd2f045ba068154ef1bf7a75483951fa1c7f1bf28a77b9540f38c",
);

const EDITABLE: Question = (
    "editablePlaylists",
    "d5c4b8096437dcc2ac9528c91dfcd299e35b747cda2f8f75d28f41f49c5092ba",
);
/// Whether a song is in Liked Songs or in any playlist one can change.
const CURATED: Question = (
    "isCurated",
    "e4ed1f91a2cc5415befedb85acf8671dc1a4bf3ca1a5b945a6386101a22e28a6",
);

const ALBUM_SONGS: usize = 50;
/// Asked about more songs at once, Spotify says nothing at all.
const CURATED_SONGS: usize = 100;
const LIBRARY_PAGE: usize = 50;
/// Ends a list that never gets to its own total.
const MAX_PAGES: usize = 40;
/// Limit concurrent Spotify requests, even for an account with many folders.
const FOLDERS_AT_ONCE: usize = 4;

/// What the library page of Spotify adds to the bare list of playlists.
#[derive(Debug, Clone, Default)]
pub struct PlaylistLooks {
    pub playlists: Vec<PlaylistCard>,
    pub liked_total: Option<i64>,
    /// Playlist URIs pinned in Spotify's library, in their pinned order.
    pub pinned_uris: Vec<String>,
}

/// How long to wait when enriching search episodes that lack their parent show via spclient.
const EPISODE_META_TIMEOUT: Duration = Duration::from_secs(3);

async fn ask_search(
    session: &Session,
    question: Question,
    text: &str,
    offset: usize,
    limit: usize,
) -> Result<Value, ServiceError> {
    ask(
        session,
        question,
        json!({
            "searchTerm": text,
            "offset": offset,
            "limit": limit,
            "numberOfTopResults": 5,
            "includeAudiobooks": false,
            "includeArtistHasConcertsField": false,
            "includePreReleases": false,
            "includeAlbumPreReleases": false,
            "includeAuthors": false,
            "includeEpisodeContentRatingsV2": false,
        }),
    )
    .await
}

pub async fn search(
    session: &Session,
    text: &str,
    kind: SearchKind,
    offset: usize,
    limit: usize,
) -> Result<SearchResults, ServiceError> {
    let question = match kind {
        SearchKind::All => SEARCH_ALL,
        SearchKind::Songs => SEARCH_SONGS,
        SearchKind::Artists => SEARCH_ARTISTS,
        SearchKind::Albums => SEARCH_ALBUMS,
        SearchKind::Playlists => SEARCH_PLAYLISTS,
    };
    let data = ask_search(session, question, text, offset, limit).await?;
    let mut results = parse_search(&data, &session.username(), offset, limit)?;
    if kind == SearchKind::All {
        enrich_episode_shows(session, &mut results.podcasts.episodes).await;
    }
    Ok(results)
}

/// Podcast shows and episodes via Pathfinder's `searchDesktop`, avoiding the heavily rate-limited
/// public Web API `/v1/search` bucket shared across librespot sessions.
pub(super) async fn search_podcasts(
    session: &Session,
    text: &str,
    offset: usize,
    limit: usize,
) -> Result<Podcasts, ServiceError> {
    let data = ask_search(session, SEARCH_ALL, text, offset, limit).await?;
    let mut podcasts = parse_search_podcasts(&data, offset, limit)?;
    enrich_episode_shows(session, &mut podcasts.episodes).await;
    apply_saved_podcast_flags(session, &mut podcasts.shows, &mut podcasts.episodes).await;
    Ok(podcasts)
}

/// Followed podcast shows from Pathfinder `libraryV3`.
pub(super) async fn followed_shows(
    session: &Session,
    offset: usize,
) -> Result<Podcasts, ServiceError> {
    let data = ask(
        session,
        LIBRARY,
        json!({
            "filters": ["Podcasts & Shows"],
            "order": null,
            "textFilter": "",
            "features": ["LIKED_SONGS", "YOUR_EPISODES_V2", "PRERELEASES"],
            "limit": PODCASTS_PAGE,
            "offset": offset,
            "flatten": false,
            "expandedFolders": [],
            "folderUri": null,
            "includeFoldersWhenFlattening": false,
        }),
    )
    .await?;
    parse_followed_shows(&data, offset)
}

/// Saved podcast episodes ("Your Episodes") via Pathfinder `fetchPlaylistContents`.
pub(super) async fn saved_episodes(
    session: &Session,
    offset: usize,
) -> Result<Podcasts, ServiceError> {
    let data = match ask(
        session,
        PLAYLIST_CONTENTS,
        json!({
            "uri": YOUR_EPISODES_URI,
            "offset": offset,
            "limit": PODCASTS_PAGE,
            "includeEpisodeContentRatingsV2": false,
        }),
    )
    .await
    {
        Ok(data) => data,
        Err(ServiceError::NotFound) => return Ok(Podcasts::default()),
        Err(err) => return Err(err),
    };
    parse_saved_episodes(&data, offset)
}

/// One podcast show and its paginated episodes via Pathfinder `queryShowMetadataV2` +
/// `queryPodcastEpisodes`, with best-effort saved flags via `areEntitiesInLibrary`.
pub(super) async fn podcast_show_page(
    session: &Session,
    uri: &str,
    offset: usize,
) -> Result<Podcasts, ServiceError> {
    let episodes_req = ask(
        session,
        SHOW_EPISODES,
        json!({
            "uri": uri,
            "offset": offset,
            "limit": PODCASTS_PAGE,
            "includeEpisodeContentRatingsV2": false,
        }),
    );
    let (show_data, episodes_data) = if offset == 0 {
        let show_req = ask(
            session,
            SHOW_METADATA,
            json!({
                "uri": uri,
                "includeContentCapabilityTrait": false,
                "includeEpisodeContentRatingsV2": false,
            }),
        );
        let (show_data, episodes_data) = tokio::try_join!(show_req, episodes_req)?;
        (Some(show_data), episodes_data)
    } else {
        (None, episodes_req.await?)
    };

    let mut result = parse_show_page(show_data.as_ref(), &episodes_data, offset)?;
    // `queryShowMetadataV2` already includes `saved` on the show; check saved state for episodes.
    apply_saved_podcast_flags(session, &mut [], &mut result.episodes).await;
    Ok(result)
}

/// Follow/unfollow a podcast show or save/remove an episode via Pathfinder library mutations.
pub(super) async fn keep_in_library(
    session: &Session,
    uri: &str,
    kept: bool,
) -> Result<(), ServiceError> {
    let (question, variables) = if kept {
        (
            ADD_TO_LIBRARY,
            json!({ "libraryItemUris": [uri], "interactionId": null }),
        )
    } else {
        (REMOVE_FROM_LIBRARY, json!({ "libraryItemUris": [uri] }))
    };
    ask(session, question, variables).await.map(drop)
}

/// Best-effort batch membership lookup via Pathfinder `areEntitiesInLibrary` (up to 50 URIs).
async fn apply_saved_podcast_flags(
    session: &Session,
    shows: &mut [Show],
    episodes: &mut [Episode],
) {
    let uris: Vec<String> = shows
        .iter()
        .map(|s| s.uri.clone())
        .chain(episodes.iter().map(|e| e.uri.clone()))
        .collect();
    if uris.is_empty() {
        return;
    }
    let mut flags = Vec::with_capacity(uris.len());
    for chunk in uris.chunks(IN_LIBRARY_BATCH) {
        match ask(session, IN_LIBRARY, json!({ "uris": chunk })).await {
            Ok(data) => match parse_in_library(&data, chunk.len()) {
                Some(chunk_flags) => flags.extend(chunk_flags),
                None => {
                    log::warn!("Spotify returned unexpected podcast library membership shape");
                    return;
                }
            },
            Err(err) => {
                log::warn!("Could not check saved podcast state via Pathfinder: {err}");
                return;
            }
        }
    }
    let targets = shows
        .iter_mut()
        .map(|s| &mut s.is_saved)
        .chain(episodes.iter_mut().map(|e| &mut e.is_saved));
    for (target, is_saved) in targets.zip(flags) {
        *target = is_saved;
    }
}

/// Fills in parent show links (and any missing cover/date/duration) for episodes returned without
/// them, using one batched `EPISODE_V4` spclient call. Best-effort: never fails or stalls search.
async fn enrich_episode_shows(session: &Session, episodes: &mut [Episode]) {
    let missing: Vec<String> = episodes
        .iter()
        .filter(|ep| ep.show.as_ref().is_none_or(|s| s.uri.is_empty() || s.name.is_empty()))
        .map(|ep| ep.uri.clone())
        .collect();
    if missing.is_empty() {
        return;
    }
    let Ok(Ok(metadata)) =
        tokio::time::timeout(EPISODE_META_TIMEOUT, fetch_items_metadata(session, &missing)).await
    else {
        return;
    };
    for ep in episodes {
        if let Some(ItemMetadata::Episode(proto)) = metadata.get(&ep.uri) {
            let built = build_episode_from_proto(&ep.uri, proto);
            if ep
                .show
                .as_ref()
                .is_none_or(|s| s.uri.is_empty() || s.name.is_empty())
            {
                ep.show = built.album;
            }
            if ep.image_url.is_none() {
                ep.image_url = built.cover_url;
            }
            if ep.release_date.is_empty()
                && let Some(date) = built.release_date
            {
                ep.release_date = date;
            }
            if ep.duration_ms == 0
                && let Some(duration) = built.duration_ms
            {
                ep.duration_ms = duration.max(0);
            }
        }
    }
}

pub async fn artist(session: &Session, uri: &str) -> Result<ArtistDetails, ServiceError> {
    let data = ask(
        session,
        ARTIST,
        json!({ "uri": uri, "locale": "", "preReleaseV2": false }),
    )
    .await?;
    parse_artist(&data)
}

pub async fn releases(
    session: &Session,
    artist_uri: &str,
    group: ReleaseGroup,
    offset: usize,
    limit: usize,
) -> Result<Page<AlbumCard>, ServiceError> {
    let (operation, field) = match group {
        ReleaseGroup::Albums => ("queryArtistDiscographyAlbums", "albums"),
        ReleaseGroup::Singles => ("queryArtistDiscographySingles", "singles"),
        ReleaseGroup::Compilations => ("queryArtistDiscographyCompilations", "compilations"),
    };
    let data = ask(
        session,
        (operation, RELEASES_HASH),
        json!({ "uri": artist_uri, "offset": offset, "limit": limit, "order": "DATE_DESC" }),
    )
    .await?;
    let artist = found(&data, "/artistUnion")?;
    Ok(release_page(
        at(artist, &format!("/discography/{field}")),
        offset,
    ))
}

/// With all songs, however long the album is.
pub async fn album(session: &Session, uri: &str) -> Result<AlbumDetails, ServiceError> {
    let page = |offset: usize| {
        ask(
            session,
            ALBUM,
            json!({ "uri": uri, "locale": "", "offset": offset, "limit": ALBUM_SONGS }),
        )
    };
    let mut album = parse_album(&page(0).await?)?;
    for _ in 1..MAX_PAGES {
        if album.songs.len() >= album.total_songs {
            break;
        }
        let more = parse_album(&page(album.songs.len()).await?)?.songs;
        if more.is_empty() {
            break;
        }
        album.songs.extend(more);
    }
    Ok(album)
}

pub async fn playlist(session: &Session, uri: &str) -> Result<PlaylistDetails, ServiceError> {
    let ask = ask(
        session,
        PLAYLIST,
        json!({ "uri": uri, "offset": 0, "limit": 1, "enableWatchFeedEntrypoint": false }),
    );
    let mut mix = pin!(fetch_playlist_mix(session, uri));
    let mut early = None;
    let data = {
        let mut ask = pin!(ask);
        loop {
            tokio::select! {
                data = &mut ask => break data?,
                answer = &mut mix, if early.is_none() => early = Some(answer),
            }
        }
    };
    let mut playlist = parse_playlist(&data, &session.username())?;
    let answer = match early {
        Some(answer) => answer,
        None => match tokio::time::timeout(MIX_GRACE, mix).await {
            Ok(answer) => answer,
            Err(_) => Err(anyhow!("Spotify did not answer in time")),
        },
    };
    match answer {
        Ok(mix) => {
            if playlist.mix_mode.is_none() && (mix.is_mixable || mix.is_mixed) {
                playlist.mix_mode = Some(MixMode::Auto);
            }
            if playlist.mix_mode.is_some() {
                playlist.is_mixed = Some(mix.is_mixed);
            }
        }
        Err(err) => {
            log::warn!("Could not find out whether a playlist is mixed: {err}");
        }
    }
    Ok(playlist)
}

/// The Made for You page, including playlists the listener has never saved.
pub async fn made_for_you(session: &Session) -> Result<Vec<PlaylistCard>, ServiceError> {
    let username = session.username();
    let mut browse_err = None;
    match browse_made_for_you(session, "spotify:page:0JQ5DAt0tbjZptfcdMSKl3", &username).await {
        Ok(mixes) if !mixes.is_empty() => return Ok(mixes),
        Ok(_) => {
            match browse_made_for_you(session, "spotify:genre:0JQ5DAt0tbjZptfcdMSKl3", &username)
                .await
            {
                Ok(mixes) if !mixes.is_empty() => return Ok(mixes),
                Ok(_) => {}
                Err(err @ ServiceError::Busy(_)) => return Err(err),
                Err(err) => browse_err = Some(err),
            }
        }
        Err(err @ ServiceError::Busy(_)) => return Err(err),
        Err(err) => browse_err = Some(err),
    }

    if let Some(ref err) = browse_err {
        log::warn!("Made for You browsePage failed ({err}); falling back to playlist search");
    } else {
        log::warn!("Made for You browsePage returned no mixes; falling back to playlist search");
    }

    let fallback = search_made_for_you(session, &username).await;
    match fallback {
        Ok(mixes) if !mixes.is_empty() => Ok(mixes),
        Ok(empty) => match browse_err {
            Some(err) => Err(err),
            None => Ok(empty),
        },
        Err(err) => Err(browse_err.unwrap_or(err)),
    }
}

async fn browse_made_for_you(
    session: &Session,
    uri: &str,
    username: &str,
) -> Result<Vec<PlaylistCard>, ServiceError> {
    let data = ask(
        session,
        BROWSE,
        json!({
            "uri": uri,
            "pagePagination": { "offset": 0, "limit": 10 },
            "sectionPagination": { "offset": 0, "limit": 10 },
            "browseEndUserIntegration": "INTEGRATION_WEB_PLAYER",
            "includeEpisodeContentRatingsV2": false,
        }),
    )
    .await?;
    Ok(parse_mixes(&data, username))
}

async fn search_made_for_you(
    session: &Session,
    username: &str,
) -> Result<Vec<PlaylistCard>, ServiceError> {
    let (daily, weekly, radar) = tokio::join!(
        ask_search(session, SEARCH_PLAYLISTS, "Daily Mix", 0, 10),
        ask_search(session, SEARCH_PLAYLISTS, "Discover Weekly", 0, 5),
        ask_search(session, SEARCH_PLAYLISTS, "Release Radar", 0, 5),
    );
    let mut cards = Vec::new();
    let mut first_err = None;
    for answer in [weekly, radar, daily] {
        match answer {
            Ok(data) => {
                if let Ok(results) = parse_search(&data, username, 0, 10) {
                    cards.extend(results.playlists.items);
                }
            }
            Err(err) if first_err.is_none() => first_err = Some(err),
            Err(_) => {}
        }
    }
    let mixes = filter_personalized_mixes(cards);
    if mixes.is_empty()
        && let Some(err) = first_err
    {
        return Err(err);
    }
    Ok(mixes)
}

fn parse_mixes(data: &Value, username: &str) -> Vec<PlaylistCard> {
    let sections = items(data, "/browse/sections/items")
        .iter()
        .chain(items(data, "/browse/sectionContainer/sections/items"));
    let cards: Vec<_> = sections
        .flat_map(|section| items(section, "/sectionItems/items"))
        .filter_map(|item| {
            let nested = at(item, "/content/data/data");
            let node = if nested.is_object() {
                nested
            } else {
                let direct = at(item, "/content/data");
                if direct.is_object() {
                    direct
                } else {
                    at(item, "/data")
                }
            };
            playlist_card(node, username)
        })
        .collect();
    sort_and_limit_mixes(cards)
}

fn filter_personalized_mixes(cards: Vec<PlaylistCard>) -> Vec<PlaylistCard> {
    let personalized = cards
        .into_iter()
        .filter(is_personalized_mix)
        .collect();
    sort_and_limit_mixes(personalized)
}

fn is_personalized_mix(card: &PlaylistCard) -> bool {
    if card.is_blend || card.uri.ends_with(SPOTIFY_DJ_PLAYLIST_ID) {
        return false;
    }
    let is_spotify_owned = card.owner.as_ref().is_some_and(|owner| {
        owner.uri.eq_ignore_ascii_case("spotify:user:spotify")
            || owner.name.eq_ignore_ascii_case("spotify")
    });
    if !is_spotify_owned {
        return false;
    }
    card.uri.starts_with("spotify:playlist:37i9dQZF1E")
        || card.uri.starts_with("spotify:playlist:37i9dQZEVX")
        || matches!(
            card.name.as_str(),
            "Discover Weekly" | "Release Radar" | "On Repeat" | "Repeat Rewind"
        )
        || card.name.starts_with("Daily Mix ")
        || card.name.ends_with(" Mix")
}

fn sort_and_limit_mixes(cards: Vec<PlaylistCard>) -> Vec<PlaylistCard> {
    let mut seen = HashSet::new();
    let mut mixes: Vec<_> = cards
        .into_iter()
        .filter(|card| !card.is_blend && !card.uri.ends_with(SPOTIFY_DJ_PLAYLIST_ID))
        .filter(|card| seen.insert(card.uri.clone()))
        .collect();
    // Keep Spotify's order within each group. The weekly lists can come after many genre mixes.
    mixes.sort_by_key(|card| match card.name.as_str() {
        "Discover Weekly" | "Release Radar" => 0,
        name if name.starts_with("Daily Mix ") => 1,
        "On Repeat" | "Repeat Rewind" => 2,
        _ => 3,
    });
    mixes.truncate(12);
    mixes
}

/// Music from followed artists, newest first. Reading the feed never marks anything as seen.
pub async fn new_releases(session: &Session) -> Result<Vec<AlbumCard>, ServiceError> {
    let data = ask(
        session,
        WHATS_NEW,
        json!({
            "offset": 0, "limit": 20, "onlyUnPlayedItems": false,
            "includedContentTypes": ["ALBUM"], "includeEpisodeContentRatingsV2": false,
        }),
    )
    .await?;
    Ok(parse_new_releases(&data))
}

fn parse_new_releases(data: &Value) -> Vec<AlbumCard> {
    let mut seen = HashSet::new();
    items(data, "/whatsNewFeedItems/items")
        .iter()
        .filter_map(|item| album_card(at(item, "/content/data")))
        .filter(|card| seen.insert(card.uri.clone()))
        .take(12)
        .collect()
}

/// The albums and artists the account keeps.
pub async fn saved(session: &Session) -> Result<Saved, ServiceError> {
    let (albums, artists) = tokio::try_join!(
        library_items(session, "Albums"),
        library_items(session, "Artists")
    )?;
    Ok(Saved {
        albums: albums.iter().filter_map(album_card).collect(),
        artists: artists.iter().filter_map(artist_card).collect(),
    })
}

/// Pictures, owner names and pins, which the bare list of playlists does not have.
pub async fn playlist_looks(session: &Session) -> Result<PlaylistLooks, ServiceError> {
    let username = session.username();
    let entries = library_entries(session, "Playlists").await?;
    Ok(parse_playlist_looks(&entries, &username))
}

fn parse_playlist_looks(entries: &[Value], username: &str) -> PlaylistLooks {
    let mut looks = PlaylistLooks::default();
    let mut seen_pins = HashSet::new();
    for entry in entries {
        let item = at(entry, "/item/data");
        if let Some(count) = item.get("count").and_then(Value::as_i64)
            && text(item, "/uri").is_some_and(|uri| uri.contains(":collection"))
        {
            looks.liked_total = Some(count);
        } else if let Some(card) = playlist_card(item, username) {
            if at(entry, "/pinned") == true
                && card
                    .uri
                    .strip_prefix("spotify:playlist:")
                    .is_some_and(|id| id != SPOTIFY_DJ_PLAYLIST_ID)
                && seen_pins.insert(card.uri.clone())
            {
                looks.pinned_uris.push(card.uri.clone());
            }
            looks.playlists.push(card);
        }
    }
    looks
}

/// The songs among `uris` that are in Liked Songs or in a playlist one can change.
pub async fn curated(session: &Session, uris: &[String]) -> Result<Vec<String>, ServiceError> {
    let answers = uris.chunks(CURATED_SONGS).map(|songs| async move {
        let data = ask(session, CURATED, json!({ "uris": songs })).await?;
        parse_curated(&data, songs)
    });
    Ok(try_join_all(answers).await?.concat())
}

/// The answers have no addresses, only the order of the question.
fn parse_curated(data: &Value, songs: &[String]) -> Result<Vec<String>, ServiceError> {
    let answers = items(data, "/lookup");
    if answers.len() != songs.len() {
        return Err(ServiceError::Unreadable("Not an answer for every song".into()));
    }
    let held = songs.iter().zip(answers);
    Ok(held
        .filter(|(_, answer)| at(answer, "/data/isCurated") == true)
        .map(|(song, _)| song.clone())
        .collect())
}

/// The playlists one can change that have the song in them.
pub async fn holding(session: &Session, song_uri: &str) -> Result<Vec<String>, ServiceError> {
    holding_in_folders(|folder_uri, offset| async move {
        let mut variables = json!({
            "offset": offset,
            "limit": LIBRARY_PAGE,
            "textFilter": "",
            "uris": [song_uri],
        });
        if let Some(folder_uri) = folder_uri {
            variables["folderUri"] = json!(folder_uri);
        }
        ask(session, EDITABLE, variables).await
    })
    .await
}

/// Visit each folder once. A failed page must not turn the remaining playlists into unchecked rows.
async fn holding_in_folders<F>(
    fetch: impl Fn(Option<String>, usize) -> F,
) -> Result<Vec<String>, ServiceError>
where
    F: Future<Output = Result<Value, ServiceError>>,
{
    let mut held = Vec::new();
    let mut seen = HashSet::new();
    let mut pending = VecDeque::from([(None, 0)]);
    while !pending.is_empty() {
        let batch: Vec<_> = pending
            .drain(..pending.len().min(FOLDERS_AT_ONCE))
            .collect();
        let requests = batch
            .iter()
            .map(|(uri, offset)| fetch(uri.clone(), *offset));
        let answers = try_join_all(requests).await?;
        for ((folder, offset), data) in batch.into_iter().zip(answers) {
            let playlists = found(&data, "/me/editablePlaylists")?;
            let page = playlists["items"]
                .as_array()
                .ok_or_else(|| ServiceError::Unreadable("Missing editable playlists".into()))?;
            for item in page {
                match editable_item(item) {
                    Some(Editable::Holding(uri)) => held.push(uri),
                    Some(Editable::Folder(uri)) if seen.insert(uri.clone()) => {
                        pending.push_back((Some(uri), 0));
                    }
                    _ => {}
                }
            }
            let next = offset + page.len();
            let count = total(playlists, next + usize::from(page.len() == LIBRARY_PAGE));
            if next < count {
                if page.is_empty() {
                    return Err(ServiceError::Unreadable(
                        "Incomplete editable playlists".into(),
                    ));
                }
                if next >= MAX_PAGES * LIBRARY_PAGE && !playlists["totalCount"].is_u64() {
                    return Err(ServiceError::Unreadable("Missing playlist count".into()));
                }
                pending.push_back((folder, next));
            }
        }
    }
    Ok(held)
}

#[derive(Debug, PartialEq, Eq)]
enum Editable {
    /// A playlist with the song.
    Holding(String),
    Folder(String),
}

fn editable_item(item: &Value) -> Option<Editable> {
    let thing = at(item, "/item/data");
    let uri = text(thing, "/uri")?.to_string();
    match text(thing, "/__typename")? {
        "Folder" => Some(Editable::Folder(uri)),
        "Playlist" if at(item, "/curates") == true => Some(Editable::Holding(uri)),
        _ => None,
    }
}

async fn library_items(session: &Session, filter: &str) -> Result<Vec<Value>, ServiceError> {
    Ok(library_entries(session, filter)
        .await?
        .into_iter()
        .map(|entry| at(&entry, "/item/data").clone())
        .collect())
}

async fn library_entries(session: &Session, filter: &str) -> Result<Vec<Value>, ServiceError> {
    let mut found_items = Vec::new();
    let mut offset = 0;
    for _ in 0..MAX_PAGES {
        let data = ask(
            session,
            LIBRARY,
            json!({
                "filters": [filter],
                "order": null,
                "textFilter": "",
                "features": ["LIKED_SONGS", "YOUR_EPISODES_V2", "PRERELEASES"],
                "limit": LIBRARY_PAGE,
                "offset": offset,
                "flatten": filter == "Playlists",
                "expandedFolders": [],
                "folderUri": null,
                "includeFoldersWhenFlattening": false,
            }),
        )
        .await?;
        let library = found(&data, "/me/libraryV3")?;
        let page = items(library, "/items");
        offset += page.len();
        found_items.extend(page.iter().cloned());
        if page.is_empty() || offset >= total(library, offset) {
            break;
        }
    }
    Ok(found_items)
}

async fn ask(
    session: &Session,
    (operation, hash): Question,
    variables: Value,
) -> Result<Value, ServiceError> {
    let body = json!({
        "operationName": operation,
        "variables": variables,
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": hash } },
    });
    let answer = send(
        session,
        Method::POST,
        ENDPOINT,
        Payload::Json(body.to_string().into_bytes()),
    )
    .await
    .map_err(|err| match err {
        ServiceError::Refused(400 | 412) => ServiceError::Outdated,
        other => other,
    })?;
    answer_data(&answer)
}

fn answer_data(body: &[u8]) -> Result<Value, ServiceError> {
    let mut answer: Value =
        serde_json::from_slice(body).map_err(|err| ServiceError::Unreadable(err.to_string()))?;
    let data = answer["data"].take();
    let problem = text(&answer, "/errors/0/message");
    // Missing artwork can be ignored. An incomplete list of editable playlists, however,
    // would make missing entries look like playlists without the song.
    let partial_ok = data.pointer("/me/editablePlaylists").is_none() && !is_empty(&data);
    if !data.is_null() && (problem.is_none() || partial_ok) {
        return Ok(data);
    }
    let problem = problem.unwrap_or("it is empty");
    if problem.contains("PersistedQuery") {
        Err(ServiceError::Outdated)
    } else {
        Err(ServiceError::Unreadable(problem.to_string()))
    }
}

/// Whether there is nothing but `null` in it.
fn is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Object(fields) => fields.values().all(is_empty),
        _ => false,
    }
}

fn parse_search(
    data: &Value,
    username: &str,
    offset: usize,
    limit: usize,
) -> Result<SearchResults, ServiceError> {
    let results = found(data, "/searchV2")?;
    let top = items(results, "/topResultsV2/itemsV2")
        .iter()
        .find_map(|item| hit(at(item, "/item/data"), username));
    Ok(SearchResults {
        top,
        songs: page(at(results, "/tracksV2"), offset, |item| {
            song(at(item, "/item/data"))
        }),
        artists: page(at(results, "/artists"), offset, |item| {
            artist_card(at(item, "/data"))
        }),
        albums: page(at(results, "/albumsV2"), offset, |item| {
            album_card(at(item, "/data"))
        }),
        playlists: page(at(results, "/playlists"), offset, |item| {
            playlist_card(at(item, "/data"), username)
        }),
        podcasts: parse_search_podcasts_in(results, offset, limit),
    })
}

fn parse_search_podcasts(
    data: &Value,
    offset: usize,
    limit: usize,
) -> Result<Podcasts, ServiceError> {
    let results = found(data, "/searchV2")?;
    Ok(parse_search_podcasts_in(results, offset, limit))
}

fn parse_search_podcasts_in(results: &Value, offset: usize, limit: usize) -> Podcasts {
    let shows_node = at(results, "/podcasts");
    let episodes_node = match at(results, "/episodes") {
        Value::Null => at(results, "/episodesV2"),
        node => node,
    };
    fn unwrap_entry(entry: &Value) -> &Value {
        match at(entry, "/data") {
            Value::Null => at(entry, "/item/data"),
            data => data,
        }
    }
    let shows: Vec<Show> = items(shows_node, "/items")
        .iter()
        .filter_map(|entry| podcast_show(unwrap_entry(entry)))
        .collect();
    let episodes: Vec<Episode> = items(episodes_node, "/items")
        .iter()
        .filter_map(|entry| podcast_episode(unwrap_entry(entry)))
        .collect();
    let shows_total = total(shows_node, offset.saturating_add(shows.len()));
    let episodes_total = total(episodes_node, offset.saturating_add(episodes.len()));
    let next = offset.saturating_add(limit);
    let next_offset = (limit > 0
        && next < 1000
        && (!shows.is_empty() || !episodes.is_empty())
        && (next < shows_total || next < episodes_total))
        .then_some(next);
    Podcasts {
        shows,
        episodes,
        next_offset,
    }
}

fn parse_followed_shows(data: &Value, offset: usize) -> Result<Podcasts, ServiceError> {
    let library = found(data, "/me/libraryV3")?;
    let entries = items(library, "/items");
    let shows: Vec<Show> = entries
        .iter()
        .filter_map(|entry| {
            let item = at(entry, "/item/data");
            let mut show = podcast_show_with_fallback_uri(item, text(entry, "/item/_uri"))?;
            show.is_saved = true;
            Some(show)
        })
        .collect();
    let next = offset.saturating_add(entries.len());
    let next_offset = (!entries.is_empty() && next < total(library, next)).then_some(next);
    Ok(Podcasts {
        shows,
        episodes: Vec::new(),
        next_offset,
    })
}

fn parse_saved_episodes(data: &Value, offset: usize) -> Result<Podcasts, ServiceError> {
    let playlist = found(data, "/playlistV2")?;
    let content = at(playlist, "/content");
    let entries = items(content, "/items");
    let episodes: Vec<Episode> = entries
        .iter()
        .filter_map(|entry| {
            let mut ep = podcast_episode(at(entry, "/itemV2/data"))?;
            ep.is_saved = true;
            Some(ep)
        })
        .collect();
    let next = offset.saturating_add(entries.len());
    let next_offset = (!entries.is_empty() && next < total(content, next)).then_some(next);
    Ok(Podcasts {
        shows: Vec::new(),
        episodes,
        next_offset,
    })
}

fn parse_show_page(
    show_data: Option<&Value>,
    episodes_data: &Value,
    offset: usize,
) -> Result<Podcasts, ServiceError> {
    let mut shows = Vec::new();
    if let Some(data) = show_data {
        let show_node = found(data, "/podcastUnionV2")?;
        let show = podcast_show(show_node).ok_or(ServiceError::NotFound)?;
        shows.push(show);
    }
    let podcast = found(episodes_data, "/podcastUnionV2")?;
    let episodes_node = at(podcast, "/episodesV2");
    let entries = items(episodes_node, "/items");
    let episodes: Vec<Episode> = entries
        .iter()
        .filter_map(|entry| {
            let data = match at(entry, "/entity/data") {
                Value::Null => at(entry, "/data"),
                node => node,
            };
            podcast_episode(data)
        })
        .collect();
    let next_offset = if !at(episodes_node, "/pagingInfo").is_null() {
        at(episodes_node, "/pagingInfo/nextOffset")
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
    } else {
        let next = offset.saturating_add(entries.len());
        (!entries.is_empty() && next < total(episodes_node, next)).then_some(next)
    };
    Ok(Podcasts {
        shows,
        episodes,
        next_offset,
    })
}

fn parse_in_library(data: &Value, expected: usize) -> Option<Vec<bool>> {
    let lookup = items(data, "/lookup");
    if lookup.len() != expected {
        return None;
    }
    Some(
        lookup
            .iter()
            .map(|entry| at(entry, "/data/saved").as_bool().unwrap_or(false))
            .collect(),
    )
}

fn valid_uri(value: &Value, prefix: &str) -> Option<String> {
    valid_uri_str(text(value, "/uri")?, prefix)
}

fn valid_uri_str(uri: &str, prefix: &str) -> Option<String> {
    let id = uri.strip_prefix(prefix)?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    Some(uri.to_string())
}

fn podcast_show(item: &Value) -> Option<Show> {
    podcast_show_with_fallback_uri(item, None)
}

fn podcast_show_with_fallback_uri(item: &Value, fallback_uri: Option<&str>) -> Option<Show> {
    let uri = valid_uri(item, "spotify:show:")
        .or_else(|| fallback_uri.and_then(|u| valid_uri_str(u, "spotify:show:")))?;
    let name = text(item, "/name")?.trim().to_string();
    let publisher = text(item, "/publisher/name")
        .or_else(|| text(item, "/publisher"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let description = text(item, "/description")
        .or_else(|| text(item, "/htmlDescription"))
        .map(plain_text)
        .unwrap_or_default();
    let is_saved = at(item, "/saved")
        .as_bool()
        .or_else(|| at(item, "/inCollection").as_bool())
        .unwrap_or(false);
    Some(Show {
        uri,
        name,
        publisher,
        description,
        image_url: largest_picture(at(item, "/coverArt/sources")),
        is_saved,
    })
}

fn podcast_episode(item: &Value) -> Option<Episode> {
    let uri = valid_uri(item, "spotify:episode:")?;
    let name = text(item, "/name")?.trim().to_string();
    let show_node = [
        "/podcastV2/data",
        "/podcastV2",
        "/podcast/data",
        "/podcast",
    ]
    .into_iter()
    .map(|path| at(item, path))
    .find(|node| !node.is_null())
    .unwrap_or(&Value::Null);
    let show = valid_uri(show_node, "spotify:show:").map(|show_uri| NamedUri {
        uri: show_uri,
        name: text(show_node, "/name")
            .unwrap_or_default()
            .trim()
            .to_string(),
    });
    let description = text(item, "/description")
        .or_else(|| text(item, "/htmlDescription"))
        .map(plain_text)
        .unwrap_or_default();
    let image_url = largest_picture(at(item, "/coverArt/sources"))
        .or_else(|| largest_picture(at(show_node, "/coverArt/sources")));
    let release_date = text(item, "/releaseDate/isoString")
        .map(|date| {
            let known = match text(item, "/releaseDate/precision") {
                Some("YEAR") => 4,
                Some("MONTH") => 7,
                _ => 10,
            };
            date.get(..known).unwrap_or(date).to_string()
        })
        .unwrap_or_default();
    let duration_ms = at(item, "/duration/totalMilliseconds")
        .as_i64()
        .or_else(|| at(item, "/episodeDuration/totalMilliseconds").as_i64())
        .unwrap_or(0)
        .max(0);
    let played = text(item, "/playedState/state") == Some("COMPLETED")
        || at(item, "/playedState/fullyPlayed") == true;
    let position = at(item, "/playedState/playPositionMilliseconds")
        .as_i64()
        .unwrap_or(0);
    let resume_ms = if !played && (0..duration_ms).contains(&position) {
        position
    } else {
        0
    };
    let playable = at(item, "/playability/playable")
        .as_bool()
        .or_else(|| text(item, "/playability/reason").map(|reason| reason == "PLAYABLE"))
        .unwrap_or(true);
    let is_saved = at(item, "/saved")
        .as_bool()
        .or_else(|| at(item, "/inCollection").as_bool())
        .unwrap_or(false);
    Some(Episode {
        uri,
        name,
        show,
        description,
        image_url,
        release_date,
        duration_ms,
        resume_ms,
        played,
        playable,
        is_saved,
    })
}

fn hit(value: &Value, username: &str) -> Option<SearchHit> {
    match text(value, "/__typename")? {
        "Track" => song(value).map(|song| SearchHit::Song(Box::new(song))),
        "Artist" => artist_card(value).map(SearchHit::Artist),
        "Album" => album_card(value).map(SearchHit::Album),
        "Playlist" => playlist_card(value, username).map(SearchHit::Playlist),
        _ => None,
    }
}

fn parse_artist(data: &Value) -> Result<ArtistDetails, ServiceError> {
    let artist = found(data, "/artistUnion")?;
    let card = artist_card(artist).ok_or(ServiceError::NotFound)?;
    let discography = at(artist, "/discography");
    let albums = release_page(at(discography, "/albums"), 0);
    let singles = release_page(at(discography, "/singles"), 0);
    let compilations = release_page(at(discography, "/compilations"), 0);

    let mut known: Vec<AlbumCard> = items(discography, "/popularReleasesAlbums/items")
        .iter()
        .filter_map(album_card)
        .collect();
    for page in [&albums, &singles, &compilations] {
        known.extend(page.items.iter().cloned());
    }
    let mut popular: Vec<Song> = items(discography, "/topTracks/items")
        .iter()
        .filter_map(|item| song(at(item, "/track")))
        .collect();
    // The popular songs come without the names of their albums.
    for album in popular.iter_mut().filter_map(|song| song.album.as_mut()) {
        if album.name.is_empty()
            && let Some(card) = known.iter().find(|card| card.uri == album.uri)
        {
            album.name.clone_from(&card.name);
        }
    }

    Ok(ArtistDetails {
        card,
        monthly_listeners: at(artist, "/stats/monthlyListeners").as_i64(),
        is_saved: at(artist, "/saved") == true,
        popular,
        albums,
        singles,
        compilations,
        related: items(artist, "/relatedContent/relatedArtists/items")
            .iter()
            .filter_map(artist_card)
            .collect(),
    })
}

fn parse_album(data: &Value) -> Result<AlbumDetails, ServiceError> {
    let album = found(data, "/albumUnion")?;
    let card = album_card(album).ok_or(ServiceError::NotFound)?;
    let songs: Vec<Song> = items(album, "/tracksV2/items")
        .iter()
        .filter_map(|item| song(at(item, "/track")))
        .map(|mut song| {
            song.album = Some(NamedUri {
                uri: card.uri.clone(),
                name: card.name.clone(),
            });
            song.cover_url.clone_from(&card.cover_url);
            song
        })
        .collect();
    let date = text(album, "/date/isoString").map(|date| {
        let known = match text(album, "/date/precision") {
            Some("YEAR") => 4,
            Some("MONTH") => 7,
            _ => 10,
        };
        date.get(..known).unwrap_or(date).to_string()
    });
    let copyright = items(album, "/copyright/items")
        .iter()
        .filter_map(|item| text(item, "/text"))
        .collect::<Vec<_>>()
        .join("\n");
    let more_by_artist = items(
        album,
        "/moreAlbumsByArtist/items/0/discography/popularReleasesAlbums/items",
    )
    .iter()
    .filter_map(album_card)
    .filter(|other| other.uri != card.uri)
    .collect();

    Ok(AlbumDetails {
        release_date: date,
        label: text(album, "/label").map(str::to_string),
        copyright: Some(copyright).filter(|text| !text.is_empty()),
        artist_image_url: largest_picture(at(
            album,
            "/artists/items/0/visuals/avatarImage/sources",
        )),
        total_songs: total(at(album, "/tracksV2"), songs.len()),
        songs,
        is_saved: at(album, "/saved") == true,
        more_by_artist,
        card,
    })
}

/// Everything but whether it is mixed, which is not in there.
fn parse_playlist(data: &Value, username: &str) -> Result<PlaylistDetails, ServiceError> {
    let playlist = found(data, "/playlistV2")?;
    let mut card = playlist_card(playlist, username).ok_or(ServiceError::NotFound)?;
    card.total_songs = at(playlist, "/content/totalCount").as_i64();
    let (members, collaborator_count) = parse_collaborators(playlist);
    Ok(PlaylistDetails {
        is_saved: card.is_own || at(playlist, "/following") == true,
        // Editable playlists switch Mix at the playlist level; non-editable playlists that
        // Spotify marks as mixable get `MixMode::Auto` once extended metadata answers.
        mix_mode: (at(playlist, "/currentUserCapabilities/canMixPlaylist") == true)
            .then_some(MixMode::Playlist),
        card,
        description: text(playlist, "/description").map(plain_text),
        owner_image_url: largest_picture(at(playlist, "/ownerV2/data/avatar/sources")),
        is_public: text(playlist, "/basePermission") != Some("BLOCKED"),
        is_shared: collaborator_count.is_some(),
        followers: at(playlist, "/followers").as_i64(),
        collaborators: members,
        collaborator_count,
        is_mixed: None,
    })
}

fn parse_collaborators(playlist: &Value) -> (Vec<Collaborator>, Option<i64>) {
    // Spotify can return only the first few members. Keep the total, excluding known viewers.
    let mut viewers = 0;
    let mut seen = HashSet::new();
    let mut people: Vec<Collaborator> = items(playlist, "/members/items")
        .iter()
        .filter_map(|item| {
            let is_owner = at(item, "/isOwner") == true;
            let level = text(item, "/permissionLevel");
            if !is_owner && level.is_some_and(|level| level != "CONTRIBUTOR") {
                viewers += 1;
                return None;
            }
            let user = at(item, "/user/data");
            let uri = text(user, "/uri")?;
            if !seen.insert(uri.to_string()) {
                return None;
            }
            let name = text(user, "/name")
                .or_else(|| text(user, "/username"))
                .unwrap_or_default()
                .to_string();
            Some(Collaborator {
                uri: uri.to_string(),
                name,
                image_url: largest_picture(at(user, "/avatar/sources")),
                is_owner,
            })
        })
        .collect();
    let total = at(playlist, "/members/totalCount")
        .as_i64()
        .unwrap_or_default()
        .saturating_sub(viewers)
        .max(people.len() as i64);
    if total < 2 {
        return (Vec::new(), None);
    }
    people.sort_by_key(|person| !person.is_owner);
    (people, Some(total))
}

/// Descriptions are written in a little HTML: links, and the usual escapes.
fn plain_text(html: &str) -> String {
    let mut plain = String::with_capacity(html.len());
    let mut in_tag = false;
    for letter in html.chars() {
        match letter {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if in_tag => {}
            letter => plain.push(letter),
        }
    }
    for (escape, letter) in [
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#34;", "\""),
        ("&#39;", "'"),
        ("&#x27;", "'"),
        ("&#x2F;", "/"),
        ("&amp;", "&"),
    ] {
        plain = plain.replace(escape, letter);
    }
    plain.trim().to_string()
}

fn release_page(group: &Value, offset: usize) -> Page<AlbumCard> {
    page(group, offset, |item| {
        album_card(at(item, "/releases/items/0"))
    })
}

fn page<T>(list: &Value, offset: usize, parse: impl Fn(&Value) -> Option<T>) -> Page<T> {
    let items: Vec<T> = items(list, "/items").iter().filter_map(parse).collect();
    Page {
        total: total(list, offset + items.len()),
        items,
        offset,
    }
}

pub(super) fn song(track: &Value) -> Option<Song> {
    let uri = text(track, "/uri").filter(|uri| uri.starts_with("spotify:track:"))?;
    let album = at(track, "/albumOfTrack");
    Some(Song {
        uri: uri.to_string(),
        name: text(track, "/name").unwrap_or_default().to_string(),
        artists: artists(track),
        album: text(album, "/uri").map(|uri| NamedUri {
            uri: uri.to_string(),
            name: text(album, "/name").unwrap_or_default().to_string(),
        }),
        cover_url: largest_picture(at(album, "/coverArt/sources")),
        duration_ms: at(track, "/duration/totalMilliseconds")
            .as_i64()
            .or_else(|| at(track, "/trackDuration/totalMilliseconds").as_i64())
            .unwrap_or(0),
        explicit: text(track, "/contentRating/label") == Some("EXPLICIT"),
        playable: at(track, "/playability/playable").as_bool().unwrap_or(true),
        spotify_plays: text(track, "/playcount")
            .and_then(|count| count.parse().ok())
            .filter(|&count: &i64| count > 0),
        added_at_ms: None,
        added_by: None,
        row_id: None,
        is_saved: false,
        listeners: Vec::new(),
        blended_for: Vec::new(),
        bpm: None,
        key: None,
    })
}

fn artists(of: &Value) -> Vec<NamedUri> {
    items(of, "/artists/items")
        .iter()
        .filter_map(|artist| {
            Some(NamedUri {
                uri: text(artist, "/uri")?.to_string(),
                name: text(artist, "/profile/name")?.to_string(),
            })
        })
        .collect()
}

fn artist_card(artist: &Value) -> Option<ArtistCard> {
    let uri = text(artist, "/uri").filter(|uri| uri.starts_with("spotify:artist:"))?;
    Some(ArtistCard {
        uri: uri.to_string(),
        name: text(artist, "/profile/name")?.to_string(),
        image_url: largest_picture(at(artist, "/visuals/avatarImage/sources")),
    })
}

fn album_card(album: &Value) -> Option<AlbumCard> {
    let uri = text(album, "/uri").filter(|uri| uri.starts_with("spotify:album:"))?;
    let year = at(album, "/date/year").as_i64().or_else(|| {
        text(album, "/date/isoString")
            .and_then(|date| date.get(..4))
            .and_then(|year| year.parse().ok())
    });
    Some(AlbumCard {
        uri: uri.to_string(),
        name: text(album, "/name")?.to_string(),
        kind: match text(album, "/type") {
            Some("SINGLE") => AlbumKind::Single,
            Some("EP") => AlbumKind::Ep,
            Some("COMPILATION") => AlbumKind::Compilation,
            _ => AlbumKind::Album,
        },
        artists: artists(album),
        cover_url: largest_picture(at(album, "/coverArt/sources")),
        year: year.and_then(|year| i32::try_from(year).ok()),
    })
}

fn playlist_card(playlist: &Value, username: &str) -> Option<PlaylistCard> {
    let uri = text(playlist, "/uri").filter(|uri| uri.starts_with("spotify:playlist:"))?;
    let owner = at(playlist, "/ownerV2/data");
    let owner_id = text(owner, "/username")
        .or_else(|| text(owner, "/uri").and_then(|uri| uri.strip_prefix("spotify:user:")));
    let is_own = owner_id.is_some_and(|id| id == username);
    Some(PlaylistCard {
        uri: uri.to_string(),
        name: text(playlist, "/name")?.to_string(),
        image_url: largest_picture(at(playlist, "/images/items/0/sources")),
        owner: owner_id.map(|id| NamedUri {
            uri: format!("spotify:user:{id}"),
            name: text(owner, "/name").unwrap_or(id).to_string(),
        }),
        total_songs: None,
        is_own,
        can_edit: at(playlist, "/currentUserCapabilities/canEditItems")
            .as_bool()
            .unwrap_or(is_own),
        added_at_ms: None,
        is_blend: is_blend(text(playlist, "/format")),
    })
}

/// Sizes are often missing, but the address of a cover or an artist's picture starts with one.
fn largest_picture(sources: &Value) -> Option<String> {
    let size = |source: &Value| {
        at(source, "/width").as_i64().unwrap_or_else(|| {
            let url = text(source, "/url").unwrap_or_default();
            if url.contains("/ab67616d0000b273") || url.contains("/ab6761610000e5eb") {
                640
            } else if url.contains("/ab67616d00004851") || url.contains("/ab6761610000f178") {
                64
            } else {
                300
            }
        })
    };
    let mut best: Option<(&str, i64)> = None;
    for source in sources.as_array().into_iter().flatten() {
        let size = size(source);
        if let Some(url) = text(source, "/url")
            && best.is_none_or(|(_, best)| size > best)
        {
            best = Some((url, size));
        }
    }
    best.map(|(url, _)| url.to_string())
}

/// The part of an answer that is `null` or says so by its type if Spotify has no such thing.
fn found<'a>(data: &'a Value, path: &str) -> Result<&'a Value, ServiceError> {
    let value = at(data, path);
    let kind = text(value, "/__typename").unwrap_or_default();
    if value.is_null() || kind.contains("NotFound") || kind == "RestrictedContent" {
        Err(ServiceError::NotFound)
    } else if kind.contains("Error") {
        let problem = text(value, "/message").unwrap_or(kind);
        Err(ServiceError::Unreadable(problem.to_string()))
    } else {
        Ok(value)
    }
}

fn at<'a>(value: &'a Value, path: &str) -> &'a Value {
    value.pointer(path).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, path: &str) -> Option<&'a str> {
    at(value, path).as_str().filter(|text| !text.is_empty())
}

fn items<'a>(value: &'a Value, path: &str) -> &'a [Value] {
    at(value, path).as_array().map_or(&[], Vec::as_slice)
}

fn total(list: &Value, at_least: usize) -> usize {
    at(list, "/totalCount")
        .as_u64()
        .and_then(|total| usize::try_from(total).ok())
        .unwrap_or(at_least)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(text: &str) -> Value {
        answer_data(text.as_bytes()).expect("an answer")
    }

    #[test]
    fn discovery_keeps_weekly_and_daily_mixes_ahead_of_other_hub_playlists() {
        let mix = |id: &str, name: &str| {
            json!({"content": {"data": {
                "uri": format!("spotify:playlist:{id}"), "name": name,
                "images": {"items": [{"sources": [{"url": "cover"}]}]}
            }}})
        };
        let daily = mix("one", "Daily Mix 1");
        let data = json!({"browse": {"sections": {"items": [
            {"sectionItems": {"items": [
                mix("jazz", "Jazz Mix"), daily, mix(SPOTIFY_DJ_PLAYLIST_ID, "DJ"),
                {"content": {"data": {"uri": "spotify:artist:a", "name": "Artist"}}}
            ]}},
            {"sectionItems": {"items": [
                null, daily, mix("weekly", "Discover Weekly"), mix("radar", "Release Radar")
            ]}}
        ]}}});
        let mixes = parse_mixes(&data, "sam");
        assert_eq!(
            mixes
                .iter()
                .map(|card| card.name.as_str())
                .collect::<Vec<_>>(),
            [
                "Discover Weekly",
                "Release Radar",
                "Daily Mix 1",
                "Jazz Mix"
            ]
        );
        assert_eq!(mixes[0].image_url.as_deref(), Some("cover"));
        assert!(parse_mixes(&Value::Null, "sam").is_empty());
    }

    #[test]
    fn discovery_reads_wrapped_browse_items_and_filters_search_fallback_to_spotify_mixes() {
        let wrapped = json!({"browse": {"sectionContainer": {"sections": {"items": [
            {"sectionItems": {"items": [
                {"content": {"data": {
                    "__typename": "PlaylistResponseWrapper",
                    "data": {
                        "__typename": "Playlist",
                        "uri": "spotify:playlist:37i9dQZF1E35daily1",
                        "name": "Daily Mix 1"
                    }
                }}}
            ]}}
        ]}}}});
        let parsed = parse_mixes(&wrapped, "sam");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "Daily Mix 1");

        let card = |uri: &str, name: &str, owner: &str| PlaylistCard {
            uri: uri.to_string(),
            name: name.to_string(),
            image_url: None,
            owner: Some(NamedUri {
                uri: format!("spotify:user:{owner}"),
                name: owner.to_string(),
            }),
            total_songs: None,
            is_own: false,
            can_edit: false,
            added_at_ms: None,
            is_blend: false,
        };
        let mixes = filter_personalized_mixes(vec![
            card("spotify:playlist:user123", "Daily Mix 1", "someone"),
            card("spotify:playlist:37i9dQZF1E35daily2", "Daily Mix 2", "spotify"),
            card("spotify:playlist:37i9dQZEVXcWeekly", "Discover Weekly", "spotify"),
            card("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M", "Today's Top Hits", "spotify"),
        ]);
        assert_eq!(
            mixes.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(),
            ["Discover Weekly", "Daily Mix 2"]
        );
    }

    #[test]
    fn new_releases_keep_the_feed_order_and_skip_unavailable_or_repeated_albums() {
        let single = json!({"content": {"data": {
            "uri": "spotify:album:a", "name": "First", "type": "SINGLE",
            "artists": {"items": [{"uri": "spotify:artist:p", "profile": {"name": "Pat"}}]},
            "coverArt": {"sources": [{"url": "art"}]}
        }}});
        let data = json!({"whatsNewFeedItems": {"items": [
            single, {"content": null}, single,
            {"content": {"data": {"uri": "spotify:episode:b", "name": "Show"}}},
            {"content": {"data": {"uri": "spotify:album:c", "name": "Last"}}}
        ]}});
        let albums = parse_new_releases(&data);
        assert_eq!(albums.len(), 2);
        assert_eq!(albums[0].kind, AlbumKind::Single);
        assert_eq!(albums[0].artists[0].name, "Pat");
        assert_eq!(albums[0].cover_url.as_deref(), Some("art"));
        assert_eq!(albums[1].name, "Last");
    }

    #[test]
    fn songs_in_a_playlist_are_told_by_their_place_in_the_question() {
        let songs = ["spotify:track:a", "spotify:track:b", "spotify:track:c"].map(str::to_string);
        let data = json!({ "lookup": [
            { "data": { "isCurated": true } },
            { "data": { "__typename": "NotFound" } },
            { "data": { "isCurated": false } },
        ] });
        assert_eq!(parse_curated(&data, &songs), Ok(vec![songs[0].clone()]));
        // Shifted answers would light up the wrong songs.
        assert!(parse_curated(&data, &songs[..2]).is_err());
        assert!(parse_curated(&json!({ "lookup": null }), &songs).is_err());
    }

    #[test]
    fn only_playlists_with_the_song_count_as_holding_it() {
        let item = |kind: &str, uri: &str, curates: bool| {
            let thing = json!({ "__typename": kind, "uri": uri, "name": "One" });
            editable_item(&json!({ "item": { "data": thing }, "pinned": false, "curates": curates }))
        };
        assert_eq!(
            item("Playlist", "spotify:playlist:one", true),
            Some(Editable::Holding("spotify:playlist:one".to_string()))
        );
        assert_eq!(item("Playlist", "spotify:playlist:two", false), None);
        assert_eq!(
            item("Folder", "spotify:user:sam:folder:aa", false),
            Some(Editable::Folder("spotify:user:sam:folder:aa".to_string()))
        );
        assert_eq!(item("PseudoPlaylist", "spotify:collection:tracks", true), None);
        assert_eq!(editable_item(&Value::Null), None);
    }

    #[tokio::test]
    async fn holding_visits_every_folder_and_page_once_even_with_a_cycle() {
        let folder = |id: usize| json!({ "item": { "data": { "__typename": "Folder", "uri": format!("folder:{id}") } } });
        let song = json!({
            "item": { "data": { "__typename": "Playlist", "uri": "spotify:playlist:last" } },
            "curates": true
        });
        let calls = std::cell::RefCell::new(HashSet::new());
        let held = holding_in_folders(|uri, offset| {
            assert!(calls.borrow_mut().insert((uri.clone(), offset)));
            let (items, count) = match (uri.as_deref(), offset) {
                (None, 0) => ((0..50).map(folder).collect(), 51),
                (None, 50) => (vec![folder(50)], 51),
                (Some("folder:50"), 0) => (vec![folder(51), folder(50)], 2),
                (Some("folder:51"), 0) => (vec![folder(0), song.clone()], 2),
                _ => (vec![], 0),
            };
            std::future::ready(Ok(json!({
                "me": { "editablePlaylists": { "items": items, "totalCount": count } }
            })))
        })
        .await
        .unwrap();
        assert_eq!(held, ["spotify:playlist:last"]);
        assert_eq!(calls.borrow().len(), 54);
    }

    #[tokio::test]
    async fn incomplete_playlist_checks_are_not_returned_as_empty() {
        let partial = br#"{"data":{"me":{"editablePlaylists":{"items":[]}}},"errors":[{"message":"timeout"}]}"#;
        assert!(matches!(
            answer_data(partial),
            Err(ServiceError::Unreadable(_))
        ));
        for page in [json!({}), json!({ "items": [], "totalCount": 1 })] {
            let answer = holding_in_folders(|_, _| {
                std::future::ready(Ok(json!({ "me": { "editablePlaylists": page } })))
            })
            .await;
            assert!(matches!(answer, Err(ServiceError::Unreadable(_))));
        }
    }

    #[test]
    fn search_reads_every_kind_and_the_best_match() {
        let results = parse_search(&sample(include_str!("samples/search.json")), "sam", 0, 10)
            .expect("results");

        let Some(SearchHit::Artist(top)) = &results.top else {
            panic!("the artist is the best match, got {:?}", results.top);
        };
        assert_eq!(top.name, "Daft Punk");
        assert_eq!(results.artists.items[0], *top);
        assert_eq!(results.artists.total, 115);

        let song = &results.songs.items[0];
        assert_eq!(song.name, "Veridis Quo");
        assert_eq!(song.artists[0].name, "Daft Punk");
        assert_eq!(song.album.as_ref().expect("album").name, "Discovery");
        assert_eq!(song.duration_ms, 345_186);
        assert!(song.playable && !song.explicit);
        assert_eq!(
            song.cover_url.as_deref(),
            Some("https://i.scdn.co/image/ab67616d0000b2731e81bff9807a9e629fce5ade")
        );
        assert_eq!(results.songs.total, 440);

        let album = &results.albums.items[0];
        assert_eq!(album.name, "Random Access Memories");
        assert_eq!((album.kind, album.year), (AlbumKind::Album, Some(2013)));

        let playlist = &results.playlists.items[0];
        assert_eq!(playlist.name, "Playlist 1");
        assert!(playlist.is_own && playlist.can_edit && playlist.image_url.is_some());
        let owner = playlist.owner.as_ref().expect("owner");
        assert_eq!((owner.name.as_str(), owner.uri.as_str()), ("Sam", "spotify:user:sam"));
    }

    #[test]
    fn an_artist_has_songs_releases_and_relatives() {
        let artist = parse_artist(&sample(include_str!("samples/artist.json"))).expect("artist");
        assert_eq!(artist.card.name, "Daft Punk");
        assert_eq!(artist.monthly_listeners, Some(28_544_257));
        let song = &artist.popular[0];
        assert_eq!(song.name, "One More Time");
        assert_eq!(song.spotify_plays, Some(1_026_996_905));
        assert_eq!(song.album.as_ref().expect("album").name, "Discovery");
        assert!(song.cover_url.as_ref().expect("cover").contains("0000b273"));
        assert_eq!((artist.albums.items.len(), artist.albums.total), (2, 14));
        assert_eq!(artist.albums.items[0].year, Some(2023));
        assert_eq!(artist.singles.items[0].kind, AlbumKind::Single);
        assert_eq!(artist.compilations.items[0].name, "Alive 2007");
        assert_eq!(artist.related[0].name, "Nile Rodgers");
    }

    #[test]
    fn a_discography_is_a_list_of_groups_with_one_release_each() {
        let data = sample(include_str!("samples/discography.json"));
        let page = release_page(at(&data, "/artistUnion/discography/all"), 50);
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.offset, 50);
        assert_eq!(page.items[0].year, Some(2023));
    }

    #[test]
    fn songs_of_an_album_carry_its_cover_and_name() {
        let album = parse_album(&sample(include_str!("samples/album.json"))).expect("album");
        assert_eq!(album.card.name, "Discovery");
        assert_eq!(album.release_date.as_deref(), Some("2001-03-12"));
        assert_eq!(album.label.as_deref(), Some("Daft Life Ltd./ADA France"));
        assert!(album.copyright.as_deref().is_some_and(|text| text.contains("2001")));
        assert_eq!((album.songs.len(), album.total_songs), (2, 14));
        let song = &album.songs[0];
        assert_eq!(song.album.as_ref().expect("album").name, "Discovery");
        assert_eq!(song.cover_url, album.card.cover_url);
        assert!(album.artist_image_url.is_some());
        assert!(album.more_by_artist.iter().all(|other| other.uri != album.card.uri));
        assert!(!album.more_by_artist.is_empty());
    }

    #[test]
    fn a_playlist_says_whose_it_is() {
        let data = sample(include_str!("samples/playlist.json"));
        let playlist = parse_playlist(&data, "someone").expect("playlist");
        assert_eq!(playlist.card.total_songs, Some(50));
        assert!(!playlist.card.is_own && !playlist.card.can_edit);
        assert!(playlist.is_public && !playlist.is_shared);
        assert!(playlist.collaborators.is_empty());
        assert_eq!(playlist.collaborator_count, None);
        assert_eq!(playlist.followers, Some(33_377_509));
        assert_eq!(playlist.description.as_deref(), Some("The hottest 50. Cover: ASHE"));

        assert!(parse_playlist(&data, "sam").expect("playlist").card.is_own);
    }

    #[test]
    fn a_shared_playlist_lists_its_collaborators_with_the_owner_first() {
        let mut data = sample(include_str!("samples/playlist.json"));
        data["playlistV2"]["members"] = json!({
            "totalCount": 4,
            "items": [
                {
                    "isOwner": false,
                    "permissionLevel": "CONTRIBUTOR",
                    "user": { "data": { "uri": "spotify:user:kiki", "name": "Kiki" } }
                },
                {
                    "isOwner": true,
                    "permissionLevel": "CONTRIBUTOR",
                    "user": { "data": { "uri": "spotify:user:sam", "name": "Sam" } }
                },
                {
                    "isOwner": false,
                    "permissionLevel": "VIEWER",
                    "user": { "data": { "uri": "spotify:user:lurker", "name": "Lurker" } }
                }
            ]
        });
        let playlist = parse_playlist(&data, "sam").expect("playlist");
        assert!(playlist.is_shared);
        assert_eq!(playlist.collaborator_count, Some(3));
        let names: Vec<&str> = playlist.collaborators.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["Sam", "Kiki"]);
        assert!(playlist.collaborators[0].is_owner && !playlist.collaborators[1].is_owner);

        // Only the owner and a viewer remain.
        data["playlistV2"]["members"]["items"].as_array_mut().unwrap().remove(0);
        data["playlistV2"]["members"]["totalCount"] = json!(2);
        let playlist = parse_playlist(&data, "sam").expect("playlist");
        assert!(!playlist.is_shared && playlist.collaborators.is_empty());
        assert_eq!(playlist.collaborator_count, None);
    }

    #[test]
    fn mix_can_only_be_switched_where_spotify_allows_it() {
        let mut data = sample(include_str!("samples/playlist.json"));
        let mode = |data: &Value| parse_playlist(data, "sam").expect("playlist").mix_mode;
        assert_eq!(mode(&data), None);
        data["playlistV2"]["format"] = json!("blend");
        assert_eq!(mode(&data), None);
        assert!(!parse_playlist(&data, "someone").unwrap().card.can_edit);
        data["playlistV2"]["format"] = json!("ordinary");
        data["playlistV2"]["currentUserCapabilities"]["canMixPlaylist"] = json!(true);
        assert_eq!(mode(&data), Some(MixMode::Playlist));
    }

    #[test]
    fn missing_things_and_forgotten_questions_are_told_apart() {
        let gone = json!({ "albumUnion": { "__typename": "NotFound" } });
        assert_eq!(parse_album(&gone), Err(ServiceError::NotFound));
        assert_eq!(parse_artist(&json!({ "artistUnion": null })), Err(ServiceError::NotFound));
        assert_eq!(
            answer_data(br#"{"errors":[{"message":"PersistedQueryNotFound"}]}"#),
            Err(ServiceError::Outdated)
        );
        assert!(matches!(answer_data(b"<html>"), Err(ServiceError::Unreadable(_))));

        // A passing failure must not look as if the thing were gone.
        let failed = br#"{"data":{"me":{"libraryV3":null}},"errors":[{"message":"timeout"}]}"#;
        assert_eq!(answer_data(failed), Err(ServiceError::Unreadable("timeout".to_string())));
        let partly = br#"{"data":{"albumUnion":{"name":"x"}},"errors":[{"message":"no colors"}]}"#;
        assert!(answer_data(partly).is_ok());
        let failed = json!({ "albumUnion": { "__typename": "GenericError" } });
        assert!(matches!(parse_album(&failed), Err(ServiceError::Unreadable(_))));
    }

    #[test]
    fn descriptions_lose_their_html() {
        assert_eq!(
            plain_text("With <a href=\"spotify:artist:1\">Ashe</a> &amp; friends, it&#x27;s &lt;3"),
            "With Ashe & friends, it's <3"
        );
    }

    #[test]
    fn playlist_looks_reads_liked_total_and_spotify_pins() {
        let entries = vec![
            json!({
                "pinned": true,
                "item": { "data": { "uri": "spotify:user:sam:collection", "count": 42 } }
            }),
            json!({
                "pinned": true,
                "item": { "data": { "uri": "spotify:playlist:one", "name": "One" } }
            }),
            json!({
                "pinned": true,
                "item": { "data": { "uri": format!("spotify:playlist:{SPOTIFY_DJ_PLAYLIST_ID}"), "name": "DJ" } }
            }),
            json!({
                "pinned": false,
                "item": { "data": { "uri": "spotify:playlist:two", "name": "Two" } }
            }),
            json!({
                "pinned": true,
                "item": { "data": { "uri": "spotify:playlist:one", "name": "One" } }
            }),
        ];
        let looks = parse_playlist_looks(&entries, "sam");
        assert_eq!(looks.liked_total, Some(42));
        assert_eq!(looks.pinned_uris, ["spotify:playlist:one"]);
        assert_eq!(looks.playlists.len(), 4);
    }

    #[test]
    fn search_reads_podcasts_and_episodes_from_pathfinder_with_pagination() {
        let data = json!({
            "searchV2": {
                "podcasts": {
                    "totalCount": 25,
                    "items": [
                        {
                            "__typename": "PodcastResponseWrapper",
                            "data": {
                                "__typename": "Podcast",
                                "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk",
                                "name": "Song Exploder",
                                "publisher": { "name": "Hrishikesh Hirway" },
                                "htmlDescription": "Musicians &amp; <b>producers</b> break down songs.",
                                "coverArt": {
                                    "sources": [
                                        { "url": "https://i.scdn.co/image/small", "width": 64 },
                                        { "url": "https://i.scdn.co/image/large", "width": 640 }
                                    ]
                                },
                                "saved": true
                            }
                        },
                        {
                            "data": {
                                "uri": "spotify:show:bad/id",
                                "name": "Ignored"
                            }
                        }
                    ]
                },
                "episodes": {
                    "totalCount": 40,
                    "items": [
                        {
                            "__typename": "EpisodeResponseWrapper",
                            "data": {
                                "__typename": "Episode",
                                "uri": "spotify:episode:512ojhOuo1ktJprKbVcKyQ",
                                "name": "Daft Punk - Instant Crush",
                                "description": "How it was made.",
                                "coverArt": {
                                    "sources": [{ "url": "https://i.scdn.co/image/ep", "width": 300 }]
                                },
                                "releaseDate": {
                                    "isoString": "2024-03-15T10:00:00Z",
                                    "precision": "DAY"
                                },
                                "duration": { "totalMilliseconds": 1_200_000 },
                                "playedState": {
                                    "state": "IN_PROGRESS",
                                    "playPositionMilliseconds": 300_000
                                },
                                "playability": { "playable": true },
                                "podcastV2": {
                                    "__typename": "PodcastResponseWrapper",
                                    "data": {
                                        "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk",
                                        "name": "Song Exploder"
                                    }
                                }
                            }
                        },
                        {
                            "item": {
                                "data": {
                                    "uri": "spotify:episode:612ojhOuo1ktJprKbVcKyR",
                                    "name": "Finished Episode",
                                    "duration": { "totalMilliseconds": 600_000 },
                                    "playedState": {
                                        "state": "COMPLETED",
                                        "playPositionMilliseconds": 600_000
                                    },
                                    "playability": { "reason": "NOT_IN_CATALOG" },
                                    "podcastV2": {
                                        "data": {
                                            "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk",
                                            "name": "Song Exploder",
                                            "coverArt": {
                                                "sources": [{ "url": "https://i.scdn.co/image/showfallback", "width": 300 }]
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    ]
                }
            }
        });

        let found = parse_search(&data, "sam", 0, 10).expect("search");
        assert_eq!(found.podcasts.shows.len(), 1);
        let show = &found.podcasts.shows[0];
        assert_eq!(show.uri, "spotify:show:4rOoJ6Egrf8K2IrywzwOMk");
        assert_eq!(show.name, "Song Exploder");
        assert_eq!(show.publisher, "Hrishikesh Hirway");
        assert_eq!(show.description, "Musicians & producers break down songs.");
        assert_eq!(show.image_url.as_deref(), Some("https://i.scdn.co/image/large"));
        assert!(show.is_saved);

        assert_eq!(found.podcasts.episodes.len(), 2);
        let ep1 = &found.podcasts.episodes[0];
        assert_eq!(ep1.uri, "spotify:episode:512ojhOuo1ktJprKbVcKyQ");
        assert_eq!(ep1.release_date, "2024-03-15");
        assert_eq!(ep1.duration_ms, 1_200_000);
        assert_eq!(ep1.resume_ms, 300_000);
        assert!(!ep1.played && ep1.playable);
        assert_eq!(ep1.show.as_ref().unwrap().name, "Song Exploder");

        let ep2 = &found.podcasts.episodes[1];
        assert!(ep2.played && ep2.resume_ms == 0 && !ep2.playable);
        assert_eq!(ep2.image_url.as_deref(), Some("https://i.scdn.co/image/showfallback"));
        assert_eq!(found.podcasts.next_offset, Some(10));

        // At the end of results, next_offset stops.
        let last_page = parse_search_podcasts(&data, 40, 10).expect("last page");
        assert_eq!(last_page.next_offset, None);
    }

    #[test]
    fn pathfinder_podcast_library_episodes_show_and_membership_parse_cleanly() {
        // 1. Followed shows via libraryV3 (including item._uri fallback and skipping non-shows)
        let library_data = json!({
            "me": {
                "libraryV3": {
                    "totalCount": 5,
                    "items": [
                        {
                            "item": {
                                "__typename": "PseudoPlaylistResponseWrapper",
                                "_uri": "spotify:collection:your-episodes",
                                "data": { "__typename": "PseudoPlaylist", "name": "Your Episodes" }
                            }
                        },
                        {
                            "item": {
                                "__typename": "PodcastOrAudiobookResponseWrapper",
                                "_uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk",
                                "data": {
                                    "__typename": "Podcast",
                                    "name": "Song Exploder",
                                    "publisher": { "name": "Hrishikesh Hirway" },
                                    "coverArt": { "sources": [{ "url": "https://i.scdn.co/image/show", "width": 640 }] }
                                }
                            }
                        }
                    ]
                }
            }
        });
        let shows = parse_followed_shows(&library_data, 0).expect("followed shows");
        assert_eq!(shows.shows.len(), 1);
        assert_eq!(shows.shows[0].uri, "spotify:show:4rOoJ6Egrf8K2IrywzwOMk");
        assert!(shows.shows[0].is_saved);
        assert_eq!(shows.next_offset, Some(2));

        // 2. Saved episodes ("Your Episodes") via fetchPlaylistContents using episodeDuration
        let your_episodes = json!({
            "playlistV2": {
                "__typename": "Playlist",
                "content": {
                    "totalCount": 1,
                    "items": [
                        {
                            "itemV2": {
                                "__typename": "EpisodeOrChapterResponseWrapper",
                                "data": {
                                    "__typename": "Episode",
                                    "uri": "spotify:episode:512ojhOuo1ktJprKbVcKyQ",
                                    "name": "Saved Ep",
                                    "description": "Notes",
                                    "episodeDuration": { "totalMilliseconds": 900_000 },
                                    "playedState": { "state": "IN_PROGRESS", "playPositionMilliseconds": 120_000 },
                                    "releaseDate": { "isoString": "2026-12-23T00:00:00Z", "precision": "DAY" },
                                    "playability": { "playable": true },
                                    "podcastV2": {
                                        "data": {
                                            "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk",
                                            "name": "Song Exploder",
                                            "coverArt": { "sources": [{ "url": "https://i.scdn.co/image/show", "width": 300 }] }
                                        }
                                    }
                                }
                            }
                        }
                    ]
                }
            }
        });
        let eps = parse_saved_episodes(&your_episodes, 0).expect("saved episodes");
        assert_eq!(eps.episodes.len(), 1);
        assert_eq!(eps.episodes[0].duration_ms, 900_000);
        assert_eq!(eps.episodes[0].resume_ms, 120_000);
        assert!(eps.episodes[0].is_saved);
        assert_eq!(eps.next_offset, None);

        // 3. Show page via queryShowMetadataV2 + queryPodcastEpisodes (entity.data + pagingInfo)
        let show_meta = json!({
            "podcastUnionV2": {
                "__typename": "Podcast",
                "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk",
                "name": "Song Exploder",
                "publisher": { "name": "Hrishikesh Hirway" },
                "description": "How songs are made.",
                "saved": true,
                "coverArt": { "sources": [{ "url": "https://i.scdn.co/image/show", "width": 640 }] }
            }
        });
        let show_eps = json!({
            "podcastUnionV2": {
                "__typename": "Podcast",
                "episodesV2": {
                    "totalCount": 50,
                    "pagingInfo": { "nextOffset": 30 },
                    "items": [
                        {
                            "entity": {
                                "data": {
                                    "__typename": "Episode",
                                    "uri": "spotify:episode:512ojhOuo1ktJprKbVcKyQ",
                                    "name": "Ep 1",
                                    "duration": { "totalMilliseconds": 600_000 },
                                    "playedState": { "state": "NOT_STARTED", "playPositionMilliseconds": 0 },
                                    "playability": { "playable": true }
                                }
                            }
                        }
                    ]
                }
            }
        });
        let page0 = parse_show_page(Some(&show_meta), &show_eps, 0).expect("show page 0");
        assert_eq!(page0.shows.len(), 1);
        assert!(page0.shows[0].is_saved);
        assert_eq!(page0.episodes.len(), 1);
        assert_eq!(page0.next_offset, Some(30));

        // 4. Membership lookup via areEntitiesInLibrary
        let lookup = json!({
            "lookup": [
                { "data": { "saved": true } },
                { "data": { "saved": false } }
            ]
        });
        assert_eq!(parse_in_library(&lookup, 2), Some(vec![true, false]));
        assert_eq!(parse_in_library(&lookup, 3), None);
    }
}
