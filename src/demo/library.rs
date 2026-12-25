//! The library of the demo: the invented playlists of its owner and the catalog behind them.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::sync::Arc;

use chrono::{Datelike, NaiveTime};

use super::dataset::{Catalog, HISTORY_DAYS, LIBRARY, OWNER, SHARED_PLAYLIST, Shelf, art_url};
use crate::library::model::{
    AlbumCard, AlbumDetails, AlbumKind, ArtistCard, ArtistDetails, LIKED_SONGS_URI, LibraryEntry,
    Page, PlaylistCard, PlaylistDetails, ReleaseGroup, Saved, SearchHit, SearchKind,
    SearchResults, Song,
};
use crate::library::{Answer, LibraryError, LibrarySource};
use crate::listen_along::BoxFuture;
use crate::spotify::catalog::PlaylistLooks;
use crate::spotify::playlists::Row;
use crate::spotify::{NamedUri, ServiceError};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const POPULAR_SONGS: usize = 10;
const SAVED_ALBUMS: usize = 24;
const SAVED_ARTISTS: usize = 18;

pub struct DemoLibrary {
    cat: Arc<Catalog>,
}

impl DemoLibrary {
    pub fn new(cat: Arc<Catalog>) -> Self {
        Self { cat }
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

    fn playlist_card(&self, playlist: usize) -> PlaylistCard {
        let item = &self.cat.playlists[playlist];
        let owner = &self.cat.people[item.owner];
        let is_own = item.owner == OWNER;
        PlaylistCard {
            uri: item.uri.clone(),
            name: item.name.clone(),
            image_url: Some(self.cat.playlist_cover_url(playlist)),
            owner: Some(NamedUri {
                uri: owner.uri.clone(),
                name: owner.name.clone(),
            }),
            total_songs: i64::try_from(item.tracks.len()).ok(),
            is_own,
            can_edit: is_own,
            added_at_ms: Some(self.days_ago(30 + 11 * playlist as i64)),
        }
    }

    fn days_ago(&self, days: i64) -> i64 {
        let today = self.cat.start_date + chrono::Duration::days(HISTORY_DAYS - 1);
        today.and_time(NaiveTime::MIN).and_utc().timestamp_millis() - days * DAY_MS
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
        let entry = |name: &str| {
            let playlist = self.cat.playlists.iter().position(|item| item.name == name)?;
            Some(LibraryEntry::Playlist(self.playlist_card(playlist)))
        };
        LIBRARY
            .iter()
            .filter_map(|shelf| match shelf {
                Shelf::Playlist(name) => entry(name),
                Shelf::Folder(name, playlists) => Some(LibraryEntry::Folder {
                    id: name.replace(' ', "-"),
                    name: name.to_string(),
                    entries: playlists.iter().filter_map(|name| entry(name)).collect(),
                }),
            })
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
        Saved {
            albums: highest(&albums, SAVED_ALBUMS)
                .map(|album| self.album_card(album))
                .collect(),
            artists: highest(&artists, SAVED_ARTISTS)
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
        let index = self.open_playlist(uri)?;
        let item = &self.cat.playlists[index];
        Ok(PlaylistDetails {
            card: self.playlist_card(index),
            description: None,
            owner_image_url: Some(self.cat.avatar_url(item.owner)),
            is_public: item.public,
            is_shared: item.name == SHARED_PLAYLIST,
            is_saved: item.owner == OWNER
                || LIBRARY
                    .iter()
                    .any(|shelf| matches!(shelf, Shelf::Playlist(name) if *name == item.name)),
            followers: item.public.then_some(item.followers),
        })
    }

    fn read_rows(&self, uri: &str) -> Result<Vec<Row>, LibraryError> {
        let cat = &self.cat;
        if uri == LIKED_SONGS_URI {
            let liked = cat.owner().liked.iter().enumerate();
            return Ok(liked
                .map(|(place, &track)| Row {
                    uri: cat.tracks[track].uri.clone(),
                    added_at_ms: Some(self.days_ago(1 + 3 * place as i64)),
                    added_by: None,
                    row_id: None,
                })
                .collect());
        }
        let playlist = &cat.playlists[self.open_playlist(uri)?];
        let is_shared = playlist.name == SHARED_PLAYLIST;
        let songs = playlist.tracks.len() as i64;
        Ok(playlist
            .tracks
            .iter()
            .enumerate()
            .map(|(place, &track)| {
                let person = if is_shared {
                    [OWNER, 1, 4, 7, 1][place % 5]
                } else {
                    playlist.owner
                };
                Row {
                    uri: cat.tracks[track].uri.clone(),
                    added_at_ms: Some(self.days_ago(2 + 5 * (songs - place as i64))),
                    added_by: Some(cat.people[person].id.clone()),
                    row_id: Some(format!("{place}")),
                }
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
        let playlists: Vec<(i32, usize)> = best(&needle, cat.playlists.len(), |playlist| {
            let item = &cat.playlists[playlist];
            (item.name.clone(), String::new(), 40)
        })
        .into_iter()
        .filter(|&(_, playlist)| cat.playlists[playlist].public)
        .collect();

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
            1 => SearchHit::Song(self.song(item)),
            _ => SearchHit::Album(self.album_card(item)),
        });

        let wanted = |this: SearchKind| kind == SearchKind::All || kind == this;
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
                |item| self.playlist_card(item),
            ),
        }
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
        Box::pin(std::future::ready(Some(self.cat.owner().id.clone())))
    }

    fn entries(&self) -> Answer<'_, Vec<LibraryEntry>> {
        ready(Ok(self.read_entries()))
    }

    fn looks(&self) -> Answer<'_, PlaylistLooks> {
        ready(Ok(PlaylistLooks {
            playlists: Vec::new(),
            liked_total: i64::try_from(self.cat.owner().liked.len()).ok(),
        }))
    }

    fn saved(&self) -> Answer<'_, Saved> {
        ready(Ok(self.read_saved()))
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
}
