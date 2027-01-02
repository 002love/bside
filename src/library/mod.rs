//! The library: own playlists and folders, search, and the pages of artists, albums and playlists.
//!
//! [`LibraryHub`] is what the web API asks. It remembers answers for a while, asks for the same
//! thing only once at a time, and keeps the last known library in the database so that it is
//! there while Spotify does not answer. Where the answers come from is up to a
//! [`LibrarySource`]: Spotify, or the invented catalog of the demo.

mod edits;
mod held;
pub mod model;
mod remembered;
mod shelf;
mod spotify_source;
#[cfg(test)]
mod tests;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::db::Database;
use crate::listen_along::BoxFuture;
use crate::spotify::catalog::PlaylistLooks;
use crate::spotify::playlists::{Row, song_of_row};
use crate::spotify::{ServiceError, Tuning};

pub use edits::{Added, NewPlaylist};
use held::HeldSongs;
use model::{
    AlbumCard, AlbumDetails, ArtistDetails, Blend, LIKED_SONGS_URI, Library, LibraryEntry, MixMode,
    Page, PlaylistCard, PlaylistDetails, ReleaseGroup, Saved, SearchKind, SearchResults, Song,
};
use remembered::{Found, Remembered};
use shelf::Shelf;
pub use spotify_source::SpotifySource;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(60 * 60);
/// About as many rows as Spotify gives at once. Long lists cost many questions, so they are kept
/// longer, and asked for again as soon as the library shows another number of songs.
const ROWS_AT_ONCE: usize = 300;
const MAX_ROWS_MINUTES: usize = 15;
const LAST_LIBRARY_KEY: &str = "library_last_known";
/// Followed by the account: the arrangement stays when somebody signs out and comes back.
const SHELF_KEY: &str = "library_shelf:";
/// Songs are remembered until there are this many of them.
const MAX_SONGS: usize = 20_000;
/// Longer than this no list waits for the tempo and key of its songs.
const TUNINGS_TIMEOUT: Duration = Duration::from_secs(3);
/// After a failure they are left out for so long. The page asks again a little later than that.
const TUNINGS_PAUSE: Duration = Duration::from_secs(15);
/// Names of people who added songs are only looked up while there are few of them.
const MAX_NAMES: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LibraryError {
    /// No Spotify account is connected.
    NotConnected,
    InvalidInput(&'static str),
    Spotify(ServiceError),
    /// The own database did not take it.
    NotKept,
}

impl fmt::Display for LibraryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotConnected => f.write_str("Connect your Spotify account to see this"),
            Self::InvalidInput(problem) => f.write_str(problem),
            Self::Spotify(err) => err.fmt(f),
            Self::NotKept => f.write_str("bside could not save this. Try again"),
        }
    }
}

impl std::error::Error for LibraryError {}

impl From<ServiceError> for LibraryError {
    fn from(err: ServiceError) -> Self {
        Self::Spotify(err)
    }
}

pub type Answer<'a, T> = BoxFuture<'a, Result<T, LibraryError>>;

pub trait LibrarySource: Send + Sync {
    /// The connected account. Nothing that is remembered for one is shown to another.
    fn account(&self) -> BoxFuture<'_, Option<String>>;
    /// Own playlists and folders.
    fn entries(&self) -> Answer<'_, Vec<LibraryEntry>>;
    /// What `entries` do not know. The library is shown without it if it does not come.
    fn looks(&self) -> Answer<'_, PlaylistLooks>;
    fn saved(&self) -> Answer<'_, Saved>;
    fn made_for_you(&self) -> Answer<'_, Vec<PlaylistCard>>;
    fn new_releases(&self) -> Answer<'_, Vec<AlbumCard>>;
    fn radio_tracks(&self, station: String) -> Answer<'_, Vec<String>>;
    fn playlist(&self, uri: String) -> Answer<'_, PlaylistDetails>;
    /// All rows of a playlist, or of Liked Songs with the latest first.
    fn rows(&self, uri: String) -> Answer<'_, Vec<Row>>;
    fn songs(&self, uris: Vec<String>) -> Answer<'_, HashMap<String, Song>>;
    /// The tempo and key of songs, if `songs` do not have them already. Empty where Spotify knows
    /// nothing, and without the songs for which something went wrong.
    fn tunings(&self, _uris: Vec<String>) -> Answer<'_, HashMap<String, Tuning>> {
        Box::pin(std::future::ready(Ok(HashMap::new())))
    }
    /// Whose taste a blend is made of, and what Spotify says about it.
    fn blend(&self, uri: String) -> Answer<'_, Blend>;
    /// The songs among `uris` that are in Liked Songs or in a playlist one can change.
    fn curated(&self, uris: Vec<String>) -> Answer<'_, Vec<String>>;
    fn artist(&self, uri: String) -> Answer<'_, ArtistDetails>;
    fn releases(
        &self,
        artist_uri: String,
        group: ReleaseGroup,
        offset: usize,
        limit: usize,
    ) -> Answer<'_, Page<AlbumCard>>;
    fn podcasts(&self, list: model::PodcastList, offset: usize) -> Answer<'_, model::Podcasts>;
    fn album(&self, uri: String) -> Answer<'_, AlbumDetails>;
    fn search(
        &self,
        text: String,
        kind: SearchKind,
        offset: usize,
        limit: usize,
    ) -> Answer<'_, SearchResults>;
    fn person_name(&self, user_uri: String) -> BoxFuture<'_, Option<String>>;

    // What follows changes the account. None of it may be sent twice.

    /// Puts songs into Liked Songs, or takes them out.
    fn save_songs(&self, uris: Vec<String>, saved: bool) -> Answer<'_, ()>;
    /// Puts an album, an artist or somebody's playlist into the library, or takes it out.
    fn keep(&self, uri: String, kept: bool) -> Answer<'_, ()>;
    /// The playlists one can change that have the song in them. Changes nothing itself.
    fn holding(&self, song_uri: String) -> Answer<'_, Vec<String>>;
    fn create_playlist(&self, name: String) -> Answer<'_, PlaylistCard>;
    fn rename_playlist(&self, uri: String, name: String) -> Answer<'_, ()>;
    /// Lets its songs flow into each other, or no longer.
    fn mix_playlist(&self, uri: String, is_mixed: bool, mode: MixMode) -> Answer<'_, ()>;
    fn delete_playlist(&self, uri: String) -> Answer<'_, ()>;
    /// To the end of the playlist.
    fn add_songs(&self, uri: String, songs: Vec<String>) -> Answer<'_, ()>;
    fn remove_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()>;
    /// In front of another row, or to the end.
    fn move_row(&self, uri: String, row: Row, before: Option<Row>) -> Answer<'_, ()>;
    /// All rows of the playlist, in the order they are to have.
    fn arrange_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()>;

    /// Folders, their order or pins are different now. They are bside's own, so Spotify never
    /// hears of it.
    fn arranged(&self) {}
}

#[derive(Clone)]
struct FetchedLibrary {
    library: Library,
    spotify_pins: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct LastLibrary {
    account: String,
    library: Library,
    #[serde(default)]
    spotify_pins: Vec<String>,
}

/// The library in bside's own arrangement, and whether it is the one Spotify has right now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LibraryView {
    #[serde(flatten)]
    pub library: Library,
    /// Playlists of anyone, the first one on top. They keep their place in the library as well.
    pub pins: Vec<PlaylistCard>,
    /// `false` if Spotify did not answer and this is the last known one.
    pub is_current: bool,
}

#[derive(Debug, Serialize)]
pub struct Discovery {
    pub made_for_you: Vec<PlaylistCard>,
    pub new_releases: Vec<AlbumCard>,
}

#[derive(Default)]
struct KnownTunings {
    of: HashMap<String, Tuning>,
    /// Songs without an answer, and when to ask about them again.
    unknown: HashMap<String, Instant>,
    /// Spotify did not answer, so nothing is asked until then.
    pause_until: Option<Instant>,
}

pub struct LibraryHub {
    source: Arc<dyn LibrarySource>,
    db_path: PathBuf,
    account: Mutex<Option<String>>,
    /// Held while something is written to the database, so that nothing is written after signing
    /// out and no two changes of the arrangement get in each other's way.
    disk: tokio::sync::Mutex<()>,
    /// Held while something changes at Spotify: one change after the other, in their order.
    changing: tokio::sync::Mutex<()>,
    /// Songs that just went into a playlist or out of it. Spotify takes a moment to say so.
    moved_songs: Mutex<Vec<edits::MovedSong>>,
    /// How many songs the lists had when the library was read last.
    sizes: Mutex<HashMap<String, i64>>,
    /// Spotify asked for a pause until then.
    pause_until: Mutex<Option<Instant>>,
    /// Separate pause bucket for podcast endpoints (Web API / secondary lookups) so a 429 there
    /// never poisons primary Pathfinder search or library calls.
    podcasts_pause_until: Mutex<Option<Instant>>,
    library: Remembered<(), FetchedLibrary>,
    saved: Remembered<(), Saved>,
    made_for_you: Remembered<(), Vec<PlaylistCard>>,
    new_releases: Remembered<(), Vec<AlbumCard>>,
    playlists: Remembered<String, PlaylistDetails>,
    rows: Remembered<String, Vec<Row>>,
    blends: Remembered<String, Blend>,
    stations: Remembered<String, Vec<String>>,
    held: HeldSongs,
    artists: Remembered<String, ArtistDetails>,
    releases: Remembered<(String, ReleaseGroup, usize, usize), Page<AlbumCard>>,
    albums: Remembered<String, AlbumDetails>,
    podcasts: Remembered<(model::PodcastList, usize), model::Podcasts>,
    podcast_searches: Remembered<(String, usize), model::Podcasts>,
    searches: Remembered<(String, SearchKind, usize, usize), SearchResults>,
    names: Remembered<String, Option<String>>,
    songs: Mutex<HashMap<String, Song>>,
    tunings: Mutex<KnownTunings>,
    /// Per-account shelf arrangement and monotonic mutation generation kept together under one
    /// lock so generation bumps and map updates are atomic against concurrent cache-miss loads.
    shelves: RwLock<(u64, HashMap<String, Shelf>)>,
}

impl LibraryHub {
    pub fn new(source: Arc<dyn LibrarySource>, db_path: PathBuf) -> Self {
        Self {
            source,
            db_path,
            account: Mutex::new(None),
            disk: tokio::sync::Mutex::new(()),
            changing: tokio::sync::Mutex::new(()),
            moved_songs: Mutex::new(Vec::new()),
            sizes: Mutex::new(HashMap::new()),
            pause_until: Mutex::new(None),
            podcasts_pause_until: Mutex::new(None),
            library: Remembered::new(|_| 2 * MINUTE, 1),
            saved: Remembered::new(|_| 5 * MINUTE, 1),
            made_for_you: Remembered::new(|items| discovery_ttl(items), 1),
            new_releases: Remembered::new(|items| discovery_ttl(items), 1),
            playlists: Remembered::new(playlist_is_good_for, 200),
            rows: Remembered::new(|rows| rows_are_good_for(rows.len()), 20),
            // The stories may only have been late.
            blends: Remembered::new(
                |blend| if blend.stories.is_empty() { 5 * MINUTE } else { HOUR },
                50,
            ),
            stations: Remembered::new(|_| 5 * MINUTE, 50),
            held: HeldSongs::default(),
            artists: Remembered::new(|_| HOUR, 200),
            releases: Remembered::new(|_| HOUR, 200),
            albums: Remembered::new(|_| 6 * HOUR, 200),
            podcasts: Remembered::new(|_| 2 * MINUTE, 50),
            podcast_searches: Remembered::new(|_| 10 * MINUTE, 200),
            searches: Remembered::new(|_| 10 * MINUTE, 200),
            // Whoever could not be looked up gets another chance soon.
            names: Remembered::new(
                |name| {
                    if name.is_some() {
                        6 * HOUR
                    } else {
                        10 * MINUTE
                    }
                },
                1000,
            ),
            songs: Mutex::new(HashMap::new()),
            tunings: Mutex::default(),
            shelves: RwLock::new((0, HashMap::new())),
        }
    }

    /// The last known one is shown until Spotify is connected, and whenever it does not answer.
    pub async fn library(&self) -> Result<LibraryView, LibraryError> {
        let known = self.known_library().await?;
        let shelf = self.shelf(&known.account).await.unwrap_or_else(|err| {
            log::warn!("Could not read the arrangement of the library: {err}");
            Shelf::default()
        });
        Ok(known.arranged(&shelf))
    }

    /// The library as it is in Spotify.
    async fn known_library(&self) -> Result<KnownLibrary, LibraryError> {
        let account = match self.connected().await {
            Ok(account) => account,
            Err(err) => {
                let last = self.last_library(None).await.ok_or(err)?;
                return Ok(KnownLibrary {
                    account: last.account,
                    library: last.library,
                    spotify_pins: last.spotify_pins,
                    is_current: false,
                });
            }
        };
        let answer = self
            .library
            .get((), || async {
                let (entries, looks) = tokio::join!(
                    self.ask(self.source.entries()),
                    self.ask(self.source.looks())
                );
                let entries = entries?;
                let looks = match looks {
                    Ok(looks) => looks,
                    Err(err) => {
                        log::warn!("Could not read the covers of the playlists: {err}");
                        self.known_looks(&account).await
                    }
                };
                let spotify_pins = looks.pinned_uris.clone();
                Ok(FetchedLibrary {
                    library: complete_library(entries, looks),
                    spotify_pins,
                })
            })
            .await;
        match answer {
            Ok(fresh) => {
                if fresh.is_new {
                    self.notice_changes(&fresh.value.library);
                    self.keep_library(&account, &fresh.value.library, &fresh.value.spotify_pins)
                        .await;
                }
                Ok(KnownLibrary {
                    account,
                    library: fresh.value.library.clone(),
                    spotify_pins: fresh.value.spotify_pins.clone(),
                    is_current: !fresh.is_old,
                })
            }
            Err(err) => match self.last_library(Some(&account)).await {
                Some(last) => Ok(KnownLibrary {
                    account,
                    library: last.library,
                    spotify_pins: last.spotify_pins,
                    is_current: false,
                }),
                None => Err(err),
            },
        }
    }

    pub async fn saved(&self) -> Result<Arc<Saved>, LibraryError> {
        self.connected().await?;
        let saved = self.saved.get((), || self.ask(self.source.saved())).await?;
        Ok(saved.value)
    }

    pub async fn discovery(&self) -> Result<Discovery, LibraryError> {
        self.connected().await?;
        let (made_for_you, new_releases) = tokio::join!(
            self.made_for_you
                .get((), || self.discover(self.source.made_for_you())),
            self.new_releases
                .get((), || self.discover(self.source.new_releases())),
        );
        Ok(Discovery {
            made_for_you: (*made_for_you?.value).clone(),
            new_releases: (*new_releases?.value).clone(),
        })
    }

    // One slow or unavailable shelf shouldn't cost the other, and secondary discovery shelves
    // must never poison the global pause bucket for primary search or library calls. Remember a
    // miss briefly too, so refreshing Home doesn't keep asking Spotify for something it can't give.
    async fn discover<T>(&self, request: Answer<'_, Vec<T>>) -> Result<Vec<T>, LibraryError> {
        if self.check_pause().is_err() {
            return Ok(Vec::new());
        }
        match tokio::time::timeout(Duration::from_secs(6), request).await {
            Ok(Ok(items)) => Ok(items),
            Ok(Err(LibraryError::NotConnected)) => Err(LibraryError::NotConnected),
            Ok(Err(err)) => {
                log::warn!("Discovery shelf request failed: {err}");
                Ok(Vec::new())
            }
            Err(_) => {
                log::warn!("Discovery shelf request timed out");
                Ok(Vec::new())
            }
        }
    }

    pub async fn playlist(&self, uri: &str) -> Result<PlaylistDetails, LibraryError> {
        if uri == LIKED_SONGS_URI {
            let total = self.all_rows(uri).await?.len();
            return Ok(liked_songs(total));
        }
        check_uri(uri, "playlist")?;
        let account = self.connected().await?;
        let playlist = self
            .playlists
            .get(uri.to_string(), || {
                self.ask(self.source.playlist(uri.to_string()))
            })
            .await?;
        if playlist.is_new {
            self.update_pin(&account, &playlist.value.card).await;
        }
        Ok((*playlist.value).clone())
    }

    /// The ones among `uris` that are in Liked Songs. The page loads the entire collection before
    /// showing its first songs. The periodic sync can still be behind, so its snapshot only counts
    /// while the collection isn't loaded.
    pub(crate) fn liked_among(
        &self,
        db: &Database,
        uris: &[String],
    ) -> anyhow::Result<HashSet<String>> {
        let Some(rows) = self.rows.current_or_guess(&LIKED_SONGS_URI.to_string()) else {
            return db.liked_among(uris);
        };
        let asked: HashSet<&String> = uris.iter().collect();
        let liked = rows.iter().map(|row| &row.uri);
        Ok(liked.filter(|uri| asked.contains(uri)).cloned().collect())
    }

    /// A part of a playlist or of Liked Songs.
    pub async fn playlist_songs(
        &self,
        uri: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Page<Song>, LibraryError> {
        if uri != LIKED_SONGS_URI {
            check_uri(uri, "playlist")?;
        }
        let rows = self.all_rows(uri).await?;
        let shown: Vec<&Row> = rows.iter().skip(offset).take(limit).collect();
        let songs = self.songs(shown.iter().map(|row| row.uri.clone())).await?;
        let mut items: Vec<Song> = shown
            .iter()
            .map(|row| song_of_row(row, songs.get(&row.uri)))
            .collect();
        self.name_the_people(&rows, &mut items).await;
        Ok(Page {
            items,
            offset,
            total: rows.len(),
        })
    }

    pub async fn radio(&self, station: &str) -> Result<model::Radio, LibraryError> {
        let Some(seed) = station.strip_prefix("spotify:station:") else {
            return Err(LibraryError::InvalidInput("This is not a Spotify station"));
        };
        let seed = format!("spotify:{seed}");
        let is_song = seed.starts_with("spotify:track:");
        check_uri(&seed, if is_song { "track" } else { "playlist" })?;
        self.connected().await?;
        let ask = || self.ask(self.source.radio_tracks(station.to_string()));
        let uris = self.stations.get(station.to_string(), ask).await?.value;
        if uris.is_empty() {
            return Err(ServiceError::NotFound.into());
        }
        let mut wanted: BTreeSet<_> = uris.iter().cloned().collect();
        if is_song {
            wanted.insert(seed.clone());
        }
        let (known, playlist) = tokio::join!(self.known_songs(&wanted), async {
            if is_song { None } else { self.playlist(&seed).await.ok() }
        });
        let known = known?;
        let songs: Vec<_> = uris.iter().filter_map(|uri| known.get(uri).cloned()).collect();
        let first = songs.first().ok_or(ServiceError::NotFound)?;
        let source = playlist.map(|p| (p.card.name, p.card.image_url))
            .or_else(|| known.get(&seed).map(|s| (s.name.clone(), s.cover_url.clone())));
        let (name, image_url) = source.map_or_else(
            || ("Radio".to_string(), None),
            |(name, image)| (format!("{name} Radio"), image),
        );
        let image_url = image_url.or_else(|| first.cover_url.clone());
        Ok(model::Radio { name, image_url, songs })
    }

    pub async fn blend(&self, uri: &str) -> Result<Blend, LibraryError> {
        check_uri(uri, "playlist")?;
        self.connected().await?;
        let ask = || self.ask(self.source.blend(uri.to_string()));
        let blend = self.blends.get(uri.to_string(), ask).await?;
        Ok((*blend.value).clone())
    }

    /// After a start, or after a while, this is what Spotify said last, so that it is there at
    /// once. The next time it is the news.
    pub async fn artist(self: &Arc<Self>, uri: &str) -> Result<ArtistDetails, LibraryError> {
        check_uri(uri, "artist")?;
        if !self.artists.knows(&uri.to_string())
            && let Some(kept) = self.kept_page(uri).await
        {
            let (hub, uri) = (Arc::clone(self), uri.to_string());
            tokio::spawn(async move { hub.fresh_artist(&uri).await });
            return Ok(kept);
        }
        self.fresh_artist(uri).await
    }

    async fn fresh_artist(&self, uri: &str) -> Result<ArtistDetails, LibraryError> {
        let account = self.connected().await?;
        let ask = || self.ask(self.source.artist(uri.to_string()));
        let artist = self.artists.get(uri.to_string(), ask).await;
        self.keep_page(&account, uri, artist).await
    }

    pub async fn releases(
        &self,
        artist_uri: &str,
        group: ReleaseGroup,
        offset: usize,
        limit: usize,
    ) -> Result<Page<AlbumCard>, LibraryError> {
        check_uri(artist_uri, "artist")?;
        self.connected().await?;
        let page = self
            .releases
            .get((artist_uri.to_string(), group, offset, limit), || {
                self.ask(
                    self.source
                        .releases(artist_uri.to_string(), group, offset, limit),
                )
            })
            .await?;
        Ok((*page.value).clone())
    }

    /// Like [`artist`](Self::artist).
    pub async fn album(self: &Arc<Self>, uri: &str) -> Result<AlbumDetails, LibraryError> {
        check_uri(uri, "album")?;
        if !self.albums.knows(&uri.to_string())
            && let Some(kept) = self.kept_page(uri).await
        {
            let (hub, uri) = (Arc::clone(self), uri.to_string());
            tokio::spawn(async move { hub.fresh_album(&uri).await });
            return Ok(kept);
        }
        self.fresh_album(uri).await
    }

    async fn fresh_album(&self, uri: &str) -> Result<AlbumDetails, LibraryError> {
        let account = self.connected().await?;
        let ask = || self.ask(self.source.album(uri.to_string()));
        let album = self.albums.get(uri.to_string(), ask).await;
        self.keep_page(&account, uri, album).await
    }

    pub async fn podcasts(
        &self,
        list: model::PodcastList,
        offset: usize,
    ) -> Result<model::Podcasts, LibraryError> {
        if let model::PodcastList::Search(raw) = list {
            let text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
            if text.is_empty() || offset >= 1000 {
                return Ok(model::Podcasts::default());
            }
            self.connected().await?;
            let key = (text.to_lowercase(), offset);
            // Reuse podcasts already returned by the `All` search for page 0 without another call.
            if offset == 0
                && !self.podcast_searches.knows(&key)
                && let Some(all) = self
                    .searches
                    .current_or_guess(&(key.0.clone(), SearchKind::All, 0, 10))
                && (!all.podcasts.shows.is_empty() || !all.podcasts.episodes.is_empty())
            {
                return Ok(all.podcasts.clone());
            }
            let found = self
                .podcast_searches
                .get(key, || async {
                    self.check_pause()?;
                    self.source
                        .podcasts(model::PodcastList::Search(text.clone()), offset)
                        .await
                })
                .await?;
            return Ok((*found.value).clone());
        }
        if let model::PodcastList::Show(uri) = &list {
            check_uri(uri, "show")?;
        }
        self.connected().await?;
        let found = self
            .podcasts
            .get((list.clone(), offset), || {
                self.ask_podcasts(self.source.podcasts(list, offset))
            })
            .await?;
        Ok((*found.value).clone())
    }

    pub async fn search(
        &self,
        text: &str,
        kind: SearchKind,
        offset: usize,
        limit: usize,
    ) -> Result<SearchResults, LibraryError> {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            return Ok(SearchResults::default());
        }
        self.connected().await?;
        let results = self
            .searches
            .get((text.to_lowercase(), kind, offset, limit), || {
                self.ask(self.source.search(text.clone(), kind, offset, limit))
            })
            .await?;
        Ok((*results.value).clone())
    }

    /// Forgets everything about the account, on the disk as well.
    pub async fn forget_account(&self) {
        self.forget();
        *self.account.lock().expect("library account") = None;
        let _writing = self.disk.lock().await;
        let db_path = self.db_path.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let db = Database::open(&db_path)?;
            db.forget_library_pages()?;
            db.set_setting_json(LAST_LIBRARY_KEY, &None::<LastLibrary>)
        })
        .await;
    }

    fn forget(&self) {
        self.library.clear();
        self.saved.clear();
        self.made_for_you.clear();
        self.new_releases.clear();
        self.playlists.clear();
        self.rows.clear();
        self.blends.clear();
        self.stations.clear();
        self.held.clear();
        self.artists.clear();
        self.releases.clear();
        self.albums.clear();
        self.podcasts.clear();
        self.podcast_searches.clear();
        self.searches.clear();
        self.names.clear();
        *self.podcasts_pause_until.lock().expect("podcasts pause") = None;
        self.sizes.lock().expect("library sizes").clear();
        self.moved_songs.lock().expect("moved songs").clear();
        self.songs.lock().expect("library songs").clear();
        let mut shelves = self.shelves.write().expect("library shelves");
        shelves.0 = shelves.0.wrapping_add(1);
        shelves.1.clear();
    }

    /// The account to answer for. What was remembered for another one is dropped.
    async fn connected(&self) -> Result<String, LibraryError> {
        let account = self
            .source
            .account()
            .await
            .ok_or(LibraryError::NotConnected)?;
        let changed = {
            let mut known = self.account.lock().expect("library account");
            let changed = known.as_ref().is_some_and(|known| *known != account);
            *known = Some(account.clone());
            changed
        };
        if changed {
            self.forget();
        }
        Ok(account)
    }

    /// Waits for an answer, unless Spotify asked to be left alone for a while.
    async fn ask<T>(&self, question: Answer<'_, T>) -> Result<T, LibraryError> {
        Self::ask_under(&self.pause_until, question).await
    }

    /// Separate rate-limit bucket for podcast requests so Web API or secondary 429s never poison
    /// primary Pathfinder search or library calls.
    pub(super) async fn ask_podcasts<T>(&self, question: Answer<'_, T>) -> Result<T, LibraryError> {
        Self::ask_under(&self.podcasts_pause_until, question).await
    }

    async fn ask_under<T>(
        bucket: &Mutex<Option<Instant>>,
        question: Answer<'_, T>,
    ) -> Result<T, LibraryError> {
        Self::check_bucket(bucket)?;
        let answer = question.await;
        if let Err(LibraryError::Spotify(ServiceError::Busy(pause))) = &answer {
            *bucket.lock().expect("library pause") = Some(Instant::now() + *pause);
        }
        answer
    }

    fn check_pause(&self) -> Result<(), LibraryError> {
        Self::check_bucket(&self.pause_until)
    }

    fn check_bucket(bucket: &Mutex<Option<Instant>>) -> Result<(), LibraryError> {
        let until = *bucket.lock().expect("library pause");
        match until.and_then(|until| until.checked_duration_since(Instant::now())) {
            Some(left) => Err(ServiceError::Busy(left).into()),
            None => Ok(()),
        }
    }

    async fn all_rows(&self, uri: &str) -> Result<Arc<Vec<Row>>, LibraryError> {
        self.connected().await?;
        let rows = self
            .rows
            .get(uri.to_string(), || {
                self.ask(self.source.rows(uri.to_string()))
            })
            .await?;
        Ok(rows.value)
    }

    async fn songs(
        &self,
        uris: impl Iterator<Item = String>,
    ) -> Result<HashMap<String, Song>, LibraryError> {
        let uris: BTreeSet<String> = uris.collect();
        let (songs, tunings) = tokio::join!(self.known_songs(&uris), self.tunings(&uris));
        let mut songs = songs?;
        for (uri, tuning) in tunings {
            if let Some(song) = songs.get_mut(&uri) {
                song.bpm = tuning.bpm;
                song.key = tuning.key;
            }
        }
        Ok(songs)
    }

    async fn known_songs(
        &self,
        uris: &BTreeSet<String>,
    ) -> Result<HashMap<String, Song>, LibraryError> {
        let mut found = HashMap::new();
        let mut missing = Vec::new();
        {
            let known = self.songs.lock().expect("library songs");
            for uri in uris {
                match known.get(uri) {
                    Some(song) => {
                        found.insert(uri.clone(), song.clone());
                    }
                    None => missing.push(uri.clone()),
                }
            }
        }
        if !missing.is_empty() {
            let fetched = self.ask(self.source.songs(missing)).await?;
            let mut known = self.songs.lock().expect("library songs");
            if known.len() + fetched.len() > MAX_SONGS {
                known.clear();
            }
            known.extend(
                fetched
                    .iter()
                    .map(|(uri, song)| (uri.clone(), song.clone())),
            );
            found.extend(fetched);
        }
        Ok(found)
    }

    /// The tempo and key of songs, as far as Spotify says them. A list is good without them, so
    /// nobody waits long for that, and after a failure they are left out for a while.
    async fn tunings(&self, uris: &BTreeSet<String>) -> HashMap<String, Tuning> {
        let missing: Vec<String> = {
            let known = self.tunings.lock().expect("library tunings");
            let is_paused = known.pause_until.is_some_and(|until| Instant::now() < until)
                || self.check_pause().is_err();
            uris.iter()
                .filter(|_| !is_paused)
                .filter(|uri| uri.starts_with("spotify:track:") && !known.of.contains_key(*uri))
                .filter(|uri| {
                    let until = known.unknown.get(*uri);
                    until.is_none_or(|until| Instant::now() >= *until)
                })
                .cloned()
                .collect()
        };
        let answer = match missing.is_empty() {
            true => Ok(Ok(HashMap::new())),
            false => {
                let question = self.source.tunings(missing.clone());
                tokio::time::timeout(TUNINGS_TIMEOUT, question).await
            }
        };
        let mut known = self.tunings.lock().expect("library tunings");
        match answer {
            Ok(Ok(mut fetched)) => {
                if known.of.len() + known.unknown.len() + missing.len() > MAX_SONGS {
                    known.of.clear();
                    known.unknown.clear();
                }
                let now = Instant::now();
                for uri in missing {
                    let pause = match fetched.remove(&uri) {
                        Some(tuning) if tuning != Tuning::default() => {
                            known.of.insert(uri, tuning);
                            continue;
                        }
                        // Spotify does not know it.
                        Some(_) => HOUR,
                        None => TUNINGS_PAUSE,
                    };
                    known.unknown.insert(uri, now + pause);
                }
            }
            Ok(Err(_)) | Err(_) => {
                log::warn!("Spotify did not say the tempo and key of songs");
                known.pause_until = Some(Instant::now() + TUNINGS_PAUSE);
            }
        }
        uris.iter()
            .filter_map(|uri| Some((uri.clone(), known.of.get(uri)?.clone())))
            .collect()
    }

    /// Says who added a song, but only where that differs from song to song.
    async fn name_the_people(&self, rows: &[Row], songs: &mut [Song]) {
        let people: BTreeSet<&str> = rows
            .iter()
            .filter_map(|row| row.added_by.as_deref())
            .collect();
        if people.len() < 2 {
            for song in songs {
                song.added_by = None;
            }
            return;
        }
        let shown: BTreeSet<String> = songs
            .iter()
            .filter_map(|song| Some(song.added_by.as_ref()?.uri.clone()))
            .collect();
        let names = join_all(shown.into_iter().take(MAX_NAMES).map(|uri| async move {
            let ask = || async {
                self.check_pause()?;
                Ok(self.source.person_name(uri.clone()).await)
            };
            let name = self.names.get(uri.clone(), ask).await.ok()?;
            Some((uri, (*name.value).clone()?))
        }));
        let names: HashMap<String, String> = names.await.into_iter().flatten().collect();
        for person in songs.iter_mut().filter_map(|song| song.added_by.as_mut()) {
            if let Some(name) = names.get(&person.uri) {
                person.name.clone_from(name);
            }
        }
    }

    /// The last known covers and names of owners are better than none.
    async fn known_looks(&self, account: &str) -> PlaylistLooks {
        let last = self.last_library(Some(account)).await;
        let (library, pinned_uris) = match last {
            Some(last) => (last.library, last.spotify_pins),
            None => (Library::default(), Vec::new()),
        };
        let mut playlists = Vec::new();
        LibraryEntry::playlists(&library.entries, &mut playlists);
        PlaylistLooks {
            playlists: playlists.into_iter().cloned().collect(),
            liked_total: library.liked_total,
            pinned_uris,
        }
    }

    /// Lists with another number of songs than before are read again when they are asked for.
    fn notice_changes(&self, library: &Library) {
        let sizes = sizes_of(library);
        let mut known = self.sizes.lock().expect("library sizes");
        for (uri, size) in &sizes {
            if known.get(uri).is_some_and(|known| known != size) {
                self.rows.forget(uri);
            }
        }
        if !known.is_empty() && *known != sizes {
            self.held.forget_known();
        }
        *known = sizes;
    }

    async fn keep_library(&self, account: &str, library: &Library, spotify_pins: &[String]) {
        let _writing = self.disk.lock().await;
        if !self.is_for(account) {
            return;
        }
        let last = LastLibrary {
            account: account.to_string(),
            library: library.clone(),
            spotify_pins: spotify_pins.to_vec(),
        };
        let db_path = self.db_path.clone();
        let kept = tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.set_setting_json(LAST_LIBRARY_KEY, &last)
        })
        .await;
        if !matches!(kept, Ok(Ok(()))) {
            log::warn!("Could not keep the library in the database");
        }
    }

    /// Whether this is still the account that is signed in.
    fn is_for(&self, account: &str) -> bool {
        self.account.lock().expect("library account").as_deref() == Some(account)
    }

    /// What the disk has about an artist or album. bside may not be connected yet.
    async fn kept_page<T: DeserializeOwned + Send + 'static>(&self, uri: &str) -> Option<T> {
        let account = self.connected().await.ok();
        let (db_path, uri) = (self.db_path.clone(), uri.to_string());
        tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.library_page(account.as_deref(), &uri, now_ms())
        })
        .await
        .ok()?
        .ok()?
    }

    /// Passes the answer on, and puts it on the disk if it is a new one.
    async fn keep_page<T: Serialize + Clone + Send + Sync + 'static>(
        &self,
        account: &str,
        uri: &str,
        answer: Result<Found<T>, LibraryError>,
    ) -> Result<T, LibraryError> {
        let is_gone = matches!(answer, Err(LibraryError::Spotify(ServiceError::NotFound)));
        let news = answer.as_ref().ok().filter(|found| found.is_new);
        let page = news.map(|found| Arc::clone(&found.value));
        if page.is_some() || is_gone {
            let _writing = self.disk.lock().await;
            if self.is_for(account) {
                let (db_path, account) = (self.db_path.clone(), account.to_string());
                let uri = uri.to_string();
                let kept = tokio::task::spawn_blocking(move || {
                    let db = Database::open(&db_path)?;
                    match page {
                        Some(page) => db.keep_library_page(&account, &uri, &*page, now_ms()),
                        None => db.forget_library_page(&uri),
                    }
                })
                .await;
                if !matches!(kept, Ok(Ok(()))) {
                    log::warn!("Could not keep a page of the library in the database");
                }
            }
        }
        answer.map(|found| (*found.value).clone())
    }

    async fn last_library(&self, account: Option<&str>) -> Option<LastLibrary> {
        let db_path = self.db_path.clone();
        let last: Option<LastLibrary> = tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.get_setting_json::<Option<LastLibrary>>(LAST_LIBRARY_KEY)
        })
        .await
        .ok()?
        .ok()?
        .flatten();
        last.filter(|last| account.is_none_or(|account| last.account == account))
    }

    fn shelf_cache_lookup_or_gen(&self, account: &str) -> Result<Shelf, u64> {
        let shelves = self.shelves.read().expect("library shelves");
        match shelves.1.get(account) {
            Some(cached) => Ok(cached.clone()),
            None => Err(shelves.0),
        }
    }

    fn cache_loaded_shelf(&self, account: &str, generation: u64, loaded: Shelf) -> Shelf {
        let mut shelves = self.shelves.write().expect("library shelves");
        if shelves.0 == generation {
            shelves.1.insert(account.to_string(), loaded.clone());
            loaded
        } else {
            shelves.1.get(account).cloned().unwrap_or(loaded)
        }
    }

    async fn shelf(&self, account: &str) -> anyhow::Result<Shelf> {
        let generation = match self.shelf_cache_lookup_or_gen(account) {
            Ok(cached) => return Ok(cached),
            Err(generation) => generation,
        };
        let db_path = self.db_path.clone();
        let key = format!("{SHELF_KEY}{account}");
        let loaded = tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.get_setting_json::<Shelf>(&key)
        })
        .await??
        .unwrap_or_default();
        Ok(self.cache_loaded_shelf(account, generation, loaded))
    }
}

/// What Spotify has, before bside puts it in its own order.
struct KnownLibrary {
    account: String,
    library: Library,
    spotify_pins: Vec<String>,
    is_current: bool,
}

impl KnownLibrary {
    fn arranged(self, shelf: &Shelf) -> LibraryView {
        LibraryView {
            pins: shelf.pinned(&self.library.entries, &self.spotify_pins, self.is_current),
            library: Library {
                entries: shelf.arrange(self.library.entries),
                liked_total: self.library.liked_total,
            },
            is_current: self.is_current,
        }
    }
}

/// How many songs each list has, as far as that is known.
fn sizes_of(library: &Library) -> HashMap<String, i64> {
    let mut playlists = Vec::new();
    LibraryEntry::playlists(&library.entries, &mut playlists);
    let liked = library
        .liked_total
        .map(|total| (LIKED_SONGS_URI.to_string(), total));
    playlists
        .into_iter()
        .filter_map(|playlist| Some((playlist.uri.clone(), playlist.total_songs?)))
        .chain(liked)
        .collect()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn check_uri(uri: &str, kind: &str) -> Result<(), LibraryError> {
    let id = uri
        .strip_prefix("spotify:")
        .and_then(|rest| rest.strip_prefix(kind))
        .and_then(|rest| rest.strip_prefix(':'));
    match id {
        Some(id) if !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric()) => Ok(()),
        _ => Err(LibraryError::InvalidInput("This is not a Spotify address")),
    }
}

fn discovery_ttl<T>(items: &[T]) -> Duration {
    if items.is_empty() { 5 * MINUTE } else { HOUR }
}

fn rows_are_good_for(rows: usize) -> Duration {
    let questions = rows.div_ceil(ROWS_AT_ONCE).clamp(1, MAX_ROWS_MINUTES);
    MINUTE * u32::try_from(questions).unwrap_or(1)
}

/// The switch for Mix is missing while nobody knows its state, so that is asked again soon.
fn playlist_is_good_for(playlist: &PlaylistDetails) -> Duration {
    if (playlist.mix_mode.is_some() || playlist.card.is_blend) && playlist.is_mixed.is_none() {
        MINUTE / 4
    } else {
        5 * MINUTE
    }
}

fn liked_songs(total: usize) -> PlaylistDetails {
    PlaylistDetails {
        card: PlaylistCard {
            uri: LIKED_SONGS_URI.to_string(),
            name: "Liked Songs".to_string(),
            image_url: None,
            owner: None,
            total_songs: i64::try_from(total).ok(),
            is_own: true,
            can_edit: false,
            added_at_ms: None,
            is_blend: false,
        },
        description: None,
        owner_image_url: None,
        is_public: false,
        is_shared: false,
        is_saved: true,
        followers: None,
        collaborators: Vec::new(),
        collaborator_count: None,
        is_mixed: None,
        mix_mode: None,
    }
}

/// Adds what the list of playlists does not know itself.
fn complete_library(mut entries: Vec<LibraryEntry>, looks: PlaylistLooks) -> Library {
    let by_uri: HashMap<&str, &PlaylistCard> = looks
        .playlists
        .iter()
        .map(|playlist| (playlist.uri.as_str(), playlist))
        .collect();
    fn walk(entries: &mut [LibraryEntry], by_uri: &HashMap<&str, &PlaylistCard>) {
        for entry in entries {
            match entry {
                LibraryEntry::Folder { entries, .. } => walk(entries, by_uri),
                LibraryEntry::Playlist(playlist) => {
                    let Some(look) = by_uri.get(playlist.uri.as_str()) else {
                        continue;
                    };
                    if playlist.image_url.is_none() {
                        playlist.image_url.clone_from(&look.image_url);
                    }
                    if playlist.name.is_empty() {
                        playlist.name.clone_from(&look.name);
                    }
                    if let (Some(owner), Some(named)) = (&mut playlist.owner, &look.owner)
                        && owner.uri == named.uri
                    {
                        owner.name.clone_from(&named.name);
                    }
                }
            }
        }
    }
    walk(&mut entries, &by_uri);
    Library {
        entries,
        liked_total: looks.liked_total,
    }
}
