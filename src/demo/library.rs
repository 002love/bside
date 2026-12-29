//! The library of the demo: the invented playlists of its owner and the catalog behind them.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use chrono::Datelike;

use super::blend::DemoBlend;
use super::dataset::{Catalog, LIBRARY, OWNER, SHARED_PLAYLIST, Shelf, art_url};
use super::lists::{OwnList, OwnLists, days_ago};
use super::player::demo_bpm;
use super::rng::fnv1a;
use crate::db::Database;
use crate::library::model::{
    AlbumCard, AlbumDetails, AlbumKind, ArtistCard, ArtistDetails, Blend, Collaborator,
    LIKED_SONGS_URI, LibraryEntry, MixMode, Page, PlaylistCard, PlaylistDetails, ReleaseGroup,
    Episode, PodcastList, Podcasts, Show, Saved, SearchHit, SearchKind, SearchResults, Song, SongKey,
};
use crate::library::{Answer, LibraryError, LibrarySource};
use crate::listen_along::BoxFuture;
use crate::spotify::catalog::PlaylistLooks;
use crate::spotify::playlists::Row;
use crate::spotify::{NamedUri, ServiceError};

const POPULAR_SONGS: usize = 10;
const SAVED_ALBUMS: usize = 24;
const SAVED_ARTISTS: usize = 18;

/// Every key with its place on the Camelot wheel and the color that Spotify gives it.
const KEYS: [(&str, &str, &str); 24] = [
    ("G♯m", "1A", "#55f2d8"),
    ("B", "1B", "#05eccb"),
    ("D♯m", "2A", "#7ff2a9"),
    ("F♯", "2B", "#3ded82"),
    ("A♯m", "3A", "#aff68e"),
    ("C♯", "3B", "#86f24e"),
    ("Fm", "4A", "#e7d9a3"),
    ("G♯", "4B", "#deca73"),
    ("Cm", "5A", "#fec0a3"),
    ("D♯", "5B", "#fea181"),
    ("Gm", "6A", "#ffadb9"),
    ("A♯", "6B", "#ff8893"),
    ("Dm", "7A", "#ffadcf"),
    ("F", "7B", "#ff80b4"),
    ("Am", "8A", "#f1ace7"),
    ("C", "8B", "#ee82d9"),
    ("Em", "9A", "#ddb4fb"),
    ("G", "9B", "#cb90ff"),
    ("Bm", "10A", "#beceff"),
    ("D", "10B", "#a0b6ff"),
    ("F♯m", "11A", "#89e3f9"),
    ("A", "11B", "#56d9f8"),
    ("C♯m", "12A", "#56eff2"),
    ("E", "12B", "#04ebeb"),
];

pub struct DemoLibrary {
    cat: Arc<Catalog>,
    lists: Arc<OwnLists>,
    db_path: PathBuf,
    /// How often the lists have started over, as far as the database knows.
    round: AtomicUsize,
}

impl DemoLibrary {
    pub fn new(cat: Arc<Catalog>, lists: Arc<OwnLists>, db_path: PathBuf) -> Self {
        Self {
            cat,
            lists,
            db_path,
            round: AtomicUsize::new(0),
        }
    }

    /// Another account each time the lists start over, so that the folders and pins of the visitors
    /// go as well.
    async fn account_now(&self) -> String {
        let (round, liked) = {
            let state = self.lists.read();
            let liked: Vec<usize> = state.liked.iter().map(|(track, _)| *track).collect();
            (state.round, liked)
        };
        if self.round.swap(round, Ordering::SeqCst) != round {
            let uris: Vec<String> = liked
                .iter()
                .map(|&track| self.cat.tracks[track].uri.clone())
                .collect();
            let now_ms = chrono::Utc::now().timestamp_millis();
            let db_path = self.db_path.clone();
            let kept = tokio::task::spawn_blocking(move || {
                Database::open(&db_path).and_then(|db| db.replace_liked_tracks(&uris, now_ms))
            })
            .await;
            match kept {
                Ok(Err(err)) => log::warn!("Could not start the demo over: {err:#}"),
                Err(err) => log::warn!("Could not start the demo over: {err}"),
                Ok(Ok(())) => {}
            }
        }
        match round {
            0 => self.cat.owner().id.clone(),
            round => format!("{}-{round}", self.cat.owner().id),
        }
    }

    fn tracks_of(&self, uris: &[String]) -> Result<Vec<usize>, LibraryError> {
        uris.iter()
            .map(|uri| self.cat.track_by_uri(uri))
            .collect::<Option<_>>()
            .ok_or_else(|| ServiceError::NotFound.into())
    }

    fn find<T>(items: &[T], uri: &str, uri_of: impl Fn(&T) -> &str) -> Result<usize, LibraryError> {
        items
            .iter()
            .position(|item| uri_of(item) == uri)
            .ok_or_else(|| ServiceError::NotFound.into())
    }

    fn artist_name(&self, artist: usize) -> NamedUri {
        let artist = &self.cat.artists[artist];
        NamedUri {
            uri: artist.uri.clone(),
            name: artist.name.clone(),
        }
    }

    fn song(&self, track: usize) -> Song {
        let cat = &self.cat;
        let item = &cat.tracks[track];
        let album = &cat.albums[item.album];
        let (key, camelot, color) = KEYS[fnv1a(&item.uri) as usize / 16 % KEYS.len()];
        Song {
            uri: item.uri.clone(),
            name: item.name.clone(),
            artists: std::iter::once(item.artist)
                .chain(item.featured.iter().copied())
                .map(|artist| self.artist_name(artist))
                .collect(),
            album: Some(NamedUri {
                uri: album.uri.clone(),
                name: album.name.clone(),
            }),
            cover_url: Some(cat.track_cover_url(track)),
            duration_ms: item.duration_ms,
            explicit: item.explicit,
            playable: true,
            spotify_plays: Some(plays_for(item.popularity, track)),
            added_at_ms: None,
            added_by: None,
            row_id: None,
            is_saved: false,
            listeners: Vec::new(),
            blended_for: Vec::new(),
            bpm: Some(demo_bpm(cat, track) as u16),
            key: Some(SongKey {
                name: key.to_string(),
                camelot: camelot.to_string(),
                color: color.to_string(),
            }),
        }
    }

    fn artist_card(&self, artist: usize) -> ArtistCard {
        let item = &self.cat.artists[artist];
        ArtistCard {
            uri: item.uri.clone(),
            name: item.name.clone(),
            image_url: Some(art_url(&format!("artist/{}", item.id))),
        }
    }

    fn album_card(&self, album: usize) -> AlbumCard {
        let item = &self.cat.albums[album];
        AlbumCard {
            uri: item.uri.clone(),
            name: item.name.clone(),
            kind: match item.album_type {
                "single" => AlbumKind::Single,
                "compilation" => AlbumKind::Compilation,
                _ => AlbumKind::Album,
            },
            artists: vec![self.artist_name(item.artist)],
            cover_url: Some(self.cat.album_cover_url(album)),
            year: Some(item.release_date.year()),
        }
    }

    /// `None` for an own one that was deleted.
    fn playlist_card(&self, playlist: usize) -> Option<PlaylistCard> {
        let item = &self.cat.playlists[playlist];
        if item.owner == OWNER {
            let state = self.lists.read();
            let list = state.lists.iter().find(|list| list.uri == item.uri)?;
            return Some(self.own_card(list));
        }
        Some(PlaylistCard {
            uri: item.uri.clone(),
            name: item.name.clone(),
            image_url: Some(self.cat.playlist_cover_url(playlist)),
            owner: Some(self.person(item.owner)),
            total_songs: i64::try_from(item.tracks.len()).ok(),
            is_own: false,
            can_edit: false,
            added_at_ms: Some(days_ago(&self.cat, 30 + 11 * playlist as i64)),
            is_blend: false,
        })
    }

    /// A new one looks like its first song, as on Spotify.
    fn own_card(&self, list: &OwnList) -> PlaylistCard {
        let first = list.rows.first().map(|row| self.cat.track_cover_url(row.track));
        PlaylistCard {
            uri: list.uri.clone(),
            name: list.name.clone(),
            image_url: match list.in_catalog {
                Some(playlist) => Some(self.cat.playlist_cover_url(playlist)),
                None => first,
            },
            owner: Some(self.person(OWNER)),
            total_songs: i64::try_from(list.rows.len()).ok(),
            is_own: true,
            can_edit: true,
            added_at_ms: Some(list.added_at_ms),
            is_blend: false,
        }
    }

    fn blend_card(&self, blend: &DemoBlend) -> PlaylistCard {
        PlaylistCard {
            uri: blend.uri.clone(),
            name: blend.name.clone(),
            image_url: blend.cover_url(&self.cat),
            owner: Some(NamedUri {
                uri: "spotify:user:spotify".to_string(),
                name: "Spotify".to_string(),
            }),
            total_songs: i64::try_from(blend.songs.len()).ok(),
            is_own: false,
            can_edit: false,
            added_at_ms: Some(days_ago(&self.cat, 9)),
            is_blend: true,
        }
    }

    fn person(&self, person: usize) -> NamedUri {
        let person = &self.cat.people[person];
        NamedUri {
            uri: person.uri.clone(),
            name: person.name.clone(),
        }
    }

    /// Newest first.
    fn releases_of(&self, artist: usize, group: ReleaseGroup) -> Vec<AlbumCard> {
        let kinds: &[AlbumKind] = match group {
            ReleaseGroup::Albums => &[AlbumKind::Album],
            ReleaseGroup::Singles => &[AlbumKind::Single, AlbumKind::Ep],
            ReleaseGroup::Compilations => &[AlbumKind::Compilation],
        };
        let mut albums: Vec<usize> = (0..self.cat.albums.len())
            .filter(|&album| self.cat.albums[album].artist == artist)
            .collect();
        albums.sort_by_key(|&album| Reverse(self.cat.albums[album].release_date));
        albums
            .into_iter()
            .map(|album| self.album_card(album))
            .filter(|card| kinds.contains(&card.kind))
            .collect()
    }

    fn read_entries(&self) -> Vec<LibraryEntry> {
        let playlists = &self.cat.playlists;
        let card = |playlist: usize| Some(LibraryEntry::Playlist(self.playlist_card(playlist)?));
        let kept = self.lists.kept(Vec::new());
        let kept = kept.iter().filter_map(|uri| match self.lists.blend(uri) {
            Some(blend) => Some(LibraryEntry::Playlist(self.blend_card(blend))),
            None => match self.lists.discovery_mix(uri) {
                Some(mix) => Some(LibraryEntry::Playlist(mix.card.clone())),
                None => card(playlists.iter().position(|item| item.uri == *uri)?),
            },
        });
        let blends = self.lists.blends.iter();
        let blends = blends
            .filter(|blend| !self.lists.is_changed(&blend.uri))
            .map(|blend| LibraryEntry::Playlist(self.blend_card(blend)));
        let entry = |name: &str| {
            let playlist = playlists.iter().position(|item| item.name == name)?;
            card(playlist).filter(|_| !self.lists.is_changed(&playlists[playlist].uri))
        };
        let new: Vec<LibraryEntry> = {
            let state = self.lists.read();
            let new = state.lists.iter().filter(|list| list.in_catalog.is_none());
            new.map(|list| LibraryEntry::Playlist(self.own_card(list))).collect()
        };
        new.into_iter()
            .chain(kept)
            .chain(LIBRARY.iter().filter_map(|shelf| match shelf {
                Shelf::Playlist(name) => entry(name),
                Shelf::Folder(name, playlists) => Some(LibraryEntry::Folder {
                    id: name.replace(' ', "-"),
                    name: name.to_string(),
                    entries: playlists.iter().filter_map(|name| entry(name)).collect(),
                }),
            }))
            .chain(blends)
            .collect()
    }

    fn read_saved(&self) -> Saved {
        let cat = &self.cat;
        let mut albums = vec![0.0; cat.albums.len()];
        let mut artists = vec![0.0; cat.artists.len()];
        for (track, love) in cat.tracks.iter().zip(&cat.owner().affinity) {
            albums[track.album] += love;
            artists[track.artist] += love;
        }
        let albums = highest(&albums, SAVED_ALBUMS).map(|album| cat.albums[album].uri.clone());
        let artists =
            highest(&artists, SAVED_ARTISTS).map(|artist| cat.artists[artist].uri.clone());
        let albums = self.lists.kept(albums.collect()).into_iter();
        let artists = self.lists.kept(artists.collect()).into_iter();
        Saved {
            albums: albums
                .filter_map(|uri| cat.albums.iter().position(|album| album.uri == uri))
                .map(|album| self.album_card(album))
                .collect(),
            artists: artists
                .filter_map(|uri| cat.artists.iter().position(|artist| artist.uri == uri))
                .map(|artist| self.artist_card(artist))
                .collect(),
        }
    }

    /// Private playlists of others stay closed, as on Spotify.
    fn open_playlist(&self, uri: &str) -> Result<usize, LibraryError> {
        let index = Self::find(&self.cat.playlists, uri, |item| &item.uri)?;
        let item = &self.cat.playlists[index];
        if item.public || item.owner == OWNER {
            Ok(index)
        } else {
            Err(ServiceError::NotFound.into())
        }
    }

    fn read_playlist(&self, uri: &str) -> Result<PlaylistDetails, LibraryError> {
        let made = {
            let state = self.lists.read();
            let mut lists = state.lists.iter();
            let made = lists.find(|list| list.uri == uri && list.in_catalog.is_none());
            made.map(|list| self.own_card(list))
        };
        if let Some(card) = made {
            return Ok(PlaylistDetails {
                card,
                description: None,
                owner_image_url: Some(self.cat.avatar_url(OWNER)),
                is_public: false,
                is_shared: false,
                is_saved: true,
                followers: None,
                collaborators: Vec::new(),
                collaborator_count: None,
                is_mixed: self.lists.is_mixed(uri),
                mix_mode: self.lists.is_mixed(uri).map(|_| MixMode::Playlist),
            });
        }
        let is_in_library = || {
            let mut library = Vec::new();
            let entries = self.read_entries();
            LibraryEntry::playlists(&entries, &mut library);
            library.iter().any(|playlist| playlist.uri == uri)
        };
        let generated = self
            .lists
            .blend(uri)
            .map(|blend| self.blend_card(blend))
            .or_else(|| self.lists.discovery_mix(uri).map(|mix| mix.card.clone()));
        if let Some(card) = generated {
            let mix_mode = card.is_blend.then_some(MixMode::Auto);
            return Ok(PlaylistDetails {
                card,
                description: None,
                owner_image_url: None,
                is_public: true,
                is_shared: false,
                is_saved: is_in_library(),
                followers: None,
                collaborators: Vec::new(),
                collaborator_count: None,
                is_mixed: self.lists.is_mixed(uri),
                mix_mode,
            });
        }
        let index = self.open_playlist(uri)?;
        let item = &self.cat.playlists[index];
        let is_shared = item.name == SHARED_PLAYLIST;
        let collaborators = if is_shared {
            [OWNER, 1, 4, 7]
                .into_iter()
                .map(|who| {
                    let person = &self.cat.people[who];
                    Collaborator {
                        uri: person.uri.clone(),
                        name: person.name.clone(),
                        image_url: Some(self.cat.avatar_url(who)),
                        is_owner: who == item.owner,
                    }
                })
                .collect()
        } else {
            Vec::new()
        };
        let collaborator_count = is_shared.then_some(collaborators.len() as i64);
        Ok(PlaylistDetails {
            card: self.playlist_card(index).ok_or(ServiceError::NotFound)?,
            description: None,
            owner_image_url: Some(self.cat.avatar_url(item.owner)),
            is_public: item.public,
            is_shared,
            is_saved: item.owner == OWNER || is_in_library(),
            followers: item.public.then_some(item.followers),
            collaborators,
            collaborator_count,
            is_mixed: self.lists.is_mixed(uri),
            mix_mode: self.lists.is_mixed(uri).map(|_| MixMode::Playlist),
        })
    }

    fn read_rows(&self, uri: &str) -> Result<Vec<Row>, LibraryError> {
        let cat = &self.cat;
        let state = self.lists.read();
        if uri == LIKED_SONGS_URI {
            let liked = state.liked.iter();
            return Ok(liked
                .map(|&(track, added_at_ms)| Row {
                    uri: cat.tracks[track].uri.clone(),
                    added_at_ms: Some(added_at_ms),
                    added_by: None,
                    row_id: None,
                    blended_for: Vec::new(),
                })
                .collect());
        }
        if let Some(list) = state.lists.iter().find(|list| list.uri == uri) {
            let rows = list.rows.iter();
            return Ok(rows
                .map(|row| Row {
                    uri: cat.tracks[row.track].uri.clone(),
                    added_at_ms: Some(row.added_at_ms),
                    added_by: Some(cat.people[row.added_by].id.clone()),
                    row_id: Some(row.row_id.clone()),
                    blended_for: Vec::new(),
                })
                .collect());
        }
        drop(state);
        if let Some(blend) = self.lists.blend(uri) {
            let songs = blend.songs.iter().enumerate();
            return Ok(songs
                .map(|(place, song)| Row {
                    uri: cat.tracks[song.track].uri.clone(),
                    added_at_ms: Some(days_ago(cat, 0)),
                    added_by: None,
                    row_id: Some(place.to_string()),
                    blended_for: blend.blended_for(cat, song),
                })
                .collect());
        }
        if let Some(mix) = self.lists.discovery_mix(uri) {
            return Ok(mix
                .tracks
                .iter()
                .map(|&track| Row {
                    uri: cat.tracks[track].uri.clone(),
                    added_at_ms: None,
                    added_by: None,
                    row_id: None,
                    blended_for: Vec::new(),
                })
                .collect());
        }
        let playlist = &cat.playlists[self.open_playlist(uri)?];
        if playlist.owner == OWNER {
            return Err(ServiceError::NotFound.into());
        }
        let songs = playlist.tracks.len() as i64;
        Ok(playlist
            .tracks
            .iter()
            .enumerate()
            .map(|(place, &track)| Row {
                uri: cat.tracks[track].uri.clone(),
                added_at_ms: Some(days_ago(cat, 2 + 5 * (songs - place as i64))),
                added_by: Some(cat.people[playlist.owner].id.clone()),
                row_id: Some(place.to_string()),
                blended_for: Vec::new(),
            })
            .collect())
    }

    fn read_artist(&self, uri: &str) -> Result<ArtistDetails, LibraryError> {
        let cat = &self.cat;
        let index = Self::find(&cat.artists, uri, |item| &item.uri)?;
        let artist = &cat.artists[index];
        let mut songs: Vec<usize> = (0..cat.tracks.len())
            .filter(|&track| {
                let track = &cat.tracks[track];
                track.artist == index || track.featured.contains(&index)
            })
            .collect();
        songs.sort_by_key(|&track| Reverse(plays_for(cat.tracks[track].popularity, track)));
        let page = |group| {
            let items = self.releases_of(index, group);
            Page {
                offset: 0,
                total: items.len(),
                items,
            }
        };
        let mut related: Vec<usize> = (0..cat.artists.len())
            .filter(|&other| {
                other != index && !cat.artists[other].guest && cat.artists[other].genre == artist.genre
            })
            .collect();
        related.sort_by_key(|&other| (cat.artists[other].popularity - artist.popularity).abs());
        Ok(ArtistDetails {
            card: self.artist_card(index),
            monthly_listeners: Some(plays_for(artist.popularity, index) / 24),
            is_saved: self.read_saved().artists.iter().any(|saved| saved.uri == uri),
            popular: songs
                .into_iter()
                .take(POPULAR_SONGS)
                .map(|track| self.song(track))
                .collect(),
            albums: page(ReleaseGroup::Albums),
            singles: page(ReleaseGroup::Singles),
            compilations: page(ReleaseGroup::Compilations),
            related: related
                .into_iter()
                .take(8)
                .map(|other| self.artist_card(other))
                .collect(),
        })
    }

    fn read_album(&self, uri: &str) -> Result<AlbumDetails, LibraryError> {
        let cat = &self.cat;
        let index = Self::find(&cat.albums, uri, |item| &item.uri)?;
        let album = &cat.albums[index];
        let mut more = self.releases_of(album.artist, ReleaseGroup::Albums);
        more.extend(self.releases_of(album.artist, ReleaseGroup::Singles));
        more.retain(|other| other.uri != uri);
        Ok(AlbumDetails {
            card: self.album_card(index),
            release_date: Some(album.release_date.to_string()),
            label: Some(album.label.clone()),
            copyright: Some(format!("© {} {}", album.release_date.year(), album.label)),
            artist_image_url: self.artist_card(album.artist).image_url,
            songs: album.tracks.iter().map(|&track| self.song(track)).collect(),
            total_songs: album.tracks.len(),
            is_saved: self.read_saved().albums.iter().any(|saved| saved.uri == uri),
            more_by_artist: more,
        })
    }

    fn find_all(&self, text: &str, kind: SearchKind, offset: usize, limit: usize) -> SearchResults {
        let cat = &self.cat;
        let needle = text.to_lowercase();
        let popularity = |track: usize| cat.tracks[track].popularity;
        let songs = best(&needle, cat.tracks.len(), |track| {
            let item = &cat.tracks[track];
            let also = format!(
                "{} {}",
                cat.all_artists_display(track),
                cat.albums[item.album].name
            );
            (item.name.clone(), also, item.popularity)
        });
        let artists = best(&needle, cat.artists.len(), |artist| {
            let item = &cat.artists[artist];
            (item.name.clone(), String::new(), item.popularity)
        });
        let albums = best(&needle, cat.albums.len(), |album| {
            let item = &cat.albums[album];
            let loudest = item.tracks.iter().map(|&track| popularity(track)).max();
            (
                item.name.clone(),
                cat.artists[item.artist].name.clone(),
                loudest.unwrap_or(0),
            )
        });
        let cards: Vec<Option<PlaylistCard>> = (0..cat.playlists.len())
            .map(|playlist| self.playlist_card(playlist).filter(|_| cat.playlists[playlist].public))
            .collect();
        let playlists = best(&needle, cards.len(), |playlist| {
            let name = cards[playlist].as_ref().map(|card| card.name.clone());
            (name.unwrap_or_default(), String::new(), 40)
        });

        let first = |found: &[(i32, usize)]| found.first().copied();
        let top = [
            first(&artists).map(|(score, item)| (score + 60, 0, item)),
            first(&songs).map(|(score, item)| (score, 1, item)),
            first(&albums).map(|(score, item)| (score + 20, 2, item)),
        ]
        .into_iter()
        .flatten()
        .max_by_key(|&(score, order, _)| (score, Reverse(order)))
        .map(|(_, kind, item)| match kind {
            0 => SearchHit::Artist(self.artist_card(item)),
            1 => SearchHit::Song(Box::new(self.song(item))),
            _ => SearchHit::Album(self.album_card(item)),
        });

        let wanted = |this: SearchKind| kind == SearchKind::All || kind == this;
        let podcasts = if kind == SearchKind::All {
            self.find_podcasts(&PodcastList::Search(text.to_string()), offset)
                .unwrap_or_default()
        } else {
            Podcasts::default()
        };
        SearchResults {
            top: top.filter(|_| kind == SearchKind::All),
            songs: part(&songs, wanted(SearchKind::Songs), offset, limit, |item| {
                self.song(item)
            }),
            artists: part(&artists, wanted(SearchKind::Artists), offset, limit, |item| {
                self.artist_card(item)
            }),
            albums: part(&albums, wanted(SearchKind::Albums), offset, limit, |item| {
                self.album_card(item)
            }),
            playlists: part(
                &playlists,
                wanted(SearchKind::Playlists),
                offset,
                limit,
                |item| cards[item].clone().expect("only those with a name are found"),
            ),
            podcasts,
        }
    }

    fn find_podcasts(&self, list: &PodcastList, offset: usize) -> Result<Podcasts, LibraryError> {
        let mut result = Podcasts::default();
        let mut initial = Vec::new();
        for show in &self.cat.shows {
            initial.push(show.uri.clone());
            initial.push(show.episodes[0].uri.clone());
        }
        let kept = self.lists.kept(initial);
        let state = self.lists.read();
        let search = |text: &str| {
            matches!(list, PodcastList::Search(q) if text.to_lowercase().contains(&q.to_lowercase()))
        };
        for (index, show) in self.cat.shows.iter().enumerate() {
            let on_page = matches!(list, PodcastList::Show(uri) if *uri == show.uri);
            let matches_show = search(&show.name) || search(&show.publisher);
            let is_saved = kept.contains(&show.uri);
            let image_url = Some(art_url(&show.art_key));
            if on_page || matches_show || (matches!(list, PodcastList::Shows) && is_saved) {
                result.shows.push(Show {
                    uri: show.uri.clone(),
                    name: show.name.clone(),
                    publisher: show.publisher.clone(),
                    description: if index == 0 {
                        "Musicians take apart their songs and tell the story of how they were made."
                    } else {
                        "A musicologist and a songwriter break down the sounds of pop music."
                    }
                    .into(),
                    image_url: image_url.clone(),
                    is_saved,
                });
            }
            for (i, ep) in show.episodes.iter().enumerate() {
                let is_saved = kept.contains(&ep.uri);
                if on_page
                    || matches_show
                    || search(&ep.name)
                    || (matches!(list, PodcastList::Episodes) && is_saved)
                {
                    let position = state.positions.get(&ep.uri).copied().unwrap_or(match i {
                        0 => ep.duration_ms / 3,
                        1 => ep.duration_ms,
                        _ => 0,
                    });
                    let played = position >= ep.duration_ms;
                    result.episodes.push(Episode {
                        uri: ep.uri.clone(),
                        name: ep.name.clone(),
                        show: Some(NamedUri {
                            uri: show.uri.clone(),
                            name: show.name.clone(),
                        }),
                        description: format!(
                            "{} explores the music behind “{}”.",
                            show.publisher, ep.name
                        ),
                        image_url: image_url.clone(),
                        release_date: ep.release_date.to_string(),
                        duration_ms: ep.duration_ms,
                        resume_ms: if played { 0 } else { position },
                        played,
                        playable: true,
                        is_saved,
                    });
                }
            }
        }
        if matches!(list, PodcastList::Show(_)) && result.shows.is_empty() {
            return Err(ServiceError::NotFound.into());
        }
        let limit = if matches!(list, PodcastList::Search(_)) {
            10
        } else {
            30
        };
        if result.shows.len().max(result.episodes.len()) > offset.saturating_add(limit) {
            result.next_offset = Some(offset + limit);
        }
        result.shows = result.shows.into_iter().skip(offset).take(limit).collect();
        result.episodes = result
            .episodes
            .into_iter()
            .skip(offset)
            .take(limit)
            .collect();
        Ok(result)
    }
}

/// A count that fits how well known something is, different for every `index`.
fn plays_for(popularity: i32, index: usize) -> i64 {
    let growth = f64::from(popularity.clamp(0, 100)) / 11.5;
    let spread = 0.75 + 0.5 * ((index * 37 % 101) as f64 / 101.0);
    (growth.exp() * 60_000.0 * spread) as i64
}

fn highest(scores: &[f64], count: usize) -> impl Iterator<Item = usize> + use<> {
    let mut order: Vec<usize> = (0..scores.len()).filter(|&item| scores[item] > 0.0).collect();
    order.sort_by(|&a, &b| scores[b].total_cmp(&scores[a]));
    order.into_iter().take(count)
}

/// The things whose name, or what belongs to them, has every word of `needle`. Best first.
fn best(
    needle: &str,
    count: usize,
    describe: impl Fn(usize) -> (String, String, i32),
) -> Vec<(i32, usize)> {
    let words: Vec<&str> = needle.split_whitespace().collect();
    let mut found: Vec<(i32, usize)> = (0..count)
        .filter_map(|item| {
            let (name, also, popularity) = describe(item);
            let name = name.to_lowercase();
            let everything = format!("{name} {}", also.to_lowercase());
            if !words.iter().all(|word| everything.contains(word)) {
                return None;
            }
            let fit = if name == needle {
                500
            } else if name.starts_with(needle) {
                250
            } else if name.contains(needle) {
                140
            } else {
                0
            };
            Some((popularity + fit, item))
        })
        .collect();
    found.sort_by_key(|&(score, item)| (Reverse(score), item));
    found
}

fn part<T>(
    found: &[(i32, usize)],
    wanted: bool,
    offset: usize,
    limit: usize,
    show: impl Fn(usize) -> T,
) -> Page<T> {
    if !wanted {
        return Page::default();
    }
    Page {
        items: found
            .iter()
            .skip(offset)
            .take(limit)
            .map(|&(_, item)| show(item))
            .collect(),
        offset,
        total: found.len(),
    }
}

fn ready<'a, T: Send + 'a>(answer: Result<T, LibraryError>) -> Answer<'a, T> {
    Box::pin(std::future::ready(answer))
}

impl LibrarySource for DemoLibrary {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { Some(self.account_now().await) })
    }

    fn entries(&self) -> Answer<'_, Vec<LibraryEntry>> {
        ready(Ok(self.read_entries()))
    }

    fn looks(&self) -> Answer<'_, PlaylistLooks> {
        ready(Ok(PlaylistLooks {
            playlists: Vec::new(),
            liked_total: i64::try_from(self.lists.read().liked.len()).ok(),
            pinned_uris: Vec::new(),
        }))
    }

    fn saved(&self) -> Answer<'_, Saved> {
        ready(Ok(self.read_saved()))
    }

    fn made_for_you(&self) -> Answer<'_, Vec<PlaylistCard>> {
        ready(Ok(self
            .lists
            .mixes
            .iter()
            .map(|mix| mix.card.clone())
            .collect()))
    }

    fn new_releases(&self) -> Answer<'_, Vec<AlbumCard>> {
        let followed = self.read_saved().artists;
        let mut albums: Vec<_> = (0..self.cat.albums.len())
            .filter(|&i| {
                let artist = &self.cat.artists[self.cat.albums[i].artist];
                followed.iter().any(|card| card.uri == artist.uri)
            })
            .collect();
        albums.sort_by_key(|&i| Reverse(self.cat.albums[i].release_date));
        ready(Ok(albums
            .into_iter()
            .take(12)
            .map(|i| self.album_card(i))
            .collect()))
    }

    fn radio_tracks(&self, station: String) -> Answer<'_, Vec<String>> {
        let tracks = self.lists.radio(&station).map(|indices| {
            indices.into_iter().map(|i| self.cat.tracks[i].uri.clone()).collect()
        });
        ready(tracks.ok_or_else(|| ServiceError::NotFound.into()))
    }

    fn playlist(&self, uri: String) -> Answer<'_, PlaylistDetails> {
        ready(self.read_playlist(&uri))
    }

    fn rows(&self, uri: String) -> Answer<'_, Vec<Row>> {
        ready(self.read_rows(&uri))
    }

    fn songs(&self, uris: Vec<String>) -> Answer<'_, HashMap<String, Song>> {
        ready(Ok(uris
            .into_iter()
            .filter_map(|uri| {
                let song = self.song(self.cat.track_by_uri(&uri)?);
                Some((uri, song))
            })
            .collect()))
    }

    fn blend(&self, uri: String) -> Answer<'_, Blend> {
        let blend = self.lists.blend(&uri).map(|blend| blend.details(&self.cat));
        ready(blend.ok_or_else(|| ServiceError::NotFound.into()))
    }

    fn curated(&self, uris: Vec<String>) -> Answer<'_, Vec<String>> {
        let state = self.lists.read();
        let is_held = |uri: &String| {
            let track = self.cat.track_by_uri(uri);
            let mut rows = state.lists.iter().flat_map(|list| &list.rows);
            state.liked.iter().any(|(liked, _)| Some(*liked) == track)
                || rows.any(|row| Some(row.track) == track)
        };
        ready(Ok(uris.into_iter().filter(is_held).collect()))
    }

    fn artist(&self, uri: String) -> Answer<'_, ArtistDetails> {
        ready(self.read_artist(&uri))
    }

    fn releases(
        &self,
        artist_uri: String,
        group: ReleaseGroup,
        offset: usize,
        limit: usize,
    ) -> Answer<'_, Page<AlbumCard>> {
        ready(
            Self::find(&self.cat.artists, &artist_uri, |item| &item.uri).map(|artist| {
                let all = self.releases_of(artist, group);
                Page {
                    total: all.len(),
                    offset,
                    items: all.into_iter().skip(offset).take(limit).collect(),
                }
            }),
        )
    }

    fn podcasts(&self, list: PodcastList, offset: usize) -> Answer<'_, Podcasts> {
        ready(self.find_podcasts(&list, offset))
    }

    fn album(&self, uri: String) -> Answer<'_, AlbumDetails> {
        ready(self.read_album(&uri))
    }

    fn search(
        &self,
        text: String,
        kind: SearchKind,
        offset: usize,
        limit: usize,
    ) -> Answer<'_, SearchResults> {
        ready(Ok(self.find_all(&text, kind, offset, limit)))
    }

    fn person_name(&self, user_uri: String) -> BoxFuture<'_, Option<String>> {
        let mut people = self.cat.people.iter();
        let name = people
            .find(|person| person.uri == user_uri)
            .map(|person| person.name.clone());
        Box::pin(std::future::ready(name))
    }

    fn save_songs(&self, uris: Vec<String>, saved: bool) -> Answer<'_, ()> {
        ready(self.tracks_of(&uris).map(|tracks| self.lists.save(&tracks, saved)))
    }

    fn keep(&self, uri: String, kept: bool) -> Answer<'_, ()> {
        if (uri.starts_with("spotify:show:") || uri.starts_with("spotify:episode:"))
            && !self.cat.shows.iter().any(|s| s.uri == uri || s.episodes.iter().any(|ep| ep.uri == uri))
        {
            return ready(Err(ServiceError::NotFound.into()));
        }
        self.lists.keep(uri, kept);
        ready(Ok(()))
    }

    fn holding(&self, song_uri: String) -> Answer<'_, Vec<String>> {
        let track = self.cat.track_by_uri(&song_uri);
        let state = self.lists.read();
        let holding = state
            .lists
            .iter()
            .filter(|list| list.rows.iter().any(|row| Some(row.track) == track));
        ready(Ok(holding.map(|list| list.uri.clone()).collect()))
    }

    fn create_playlist(&self, name: String) -> Answer<'_, PlaylistCard> {
        let list = self.lists.create(name);
        ready(list.map(|list| self.own_card(&list)).map_err(Into::into))
    }

    fn rename_playlist(&self, uri: String, name: String) -> Answer<'_, ()> {
        ready(self.lists.rename(&uri, name).map_err(Into::into))
    }

    fn mix_playlist(&self, uri: String, is_mixed: bool, _mode: MixMode) -> Answer<'_, ()> {
        ready(self.lists.mix(&uri, is_mixed).map_err(Into::into))
    }

    fn delete_playlist(&self, uri: String) -> Answer<'_, ()> {
        ready(self.lists.delete(&uri).map_err(Into::into))
    }

    fn add_songs(&self, uri: String, songs: Vec<String>) -> Answer<'_, ()> {
        let tracks = self.tracks_of(&songs);
        ready(tracks.and_then(|tracks| Ok(self.lists.add(&uri, &tracks)?)))
    }

    fn remove_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()> {
        let ids: Vec<&str> = rows.iter().filter_map(|row| row.row_id.as_deref()).collect();
        ready(self.lists.remove(&uri, &ids).map_err(Into::into))
    }

    fn move_row(&self, uri: String, row: Row, before: Option<Row>) -> Answer<'_, ()> {
        let before = before.and_then(|row| row.row_id);
        let row_id = row.row_id.unwrap_or_default();
        ready(self.lists.move_row(&uri, &row_id, before.as_deref()).map_err(Into::into))
    }

    fn arrange_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()> {
        let ids: Vec<&str> = rows.iter().filter_map(|row| row.row_id.as_deref()).collect();
        ready(self.lists.arrange(&uri, &ids).map_err(Into::into))
    }

    fn arranged(&self) {
        self.lists.note_change();
    }
}
