//! Changes in the library: songs in and out of playlists, playlists, folders and pins.
//!
//! Songs and playlists change at Spotify, folders and pins only in bside. A change is sent once.
//! If it worked, bside takes it over into what it remembers instead of reading everything again;
//! if it did not, or nobody knows, what it remembers is forgotten and read again.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use url::Url;

use super::model::{LIKED_SONGS_URI, Library, LibraryEntry, PlaylistCard};
use super::remembered::Found;
use super::shelf::{Shelf, clean_name};
use super::{LibraryError, LibraryHub, LibraryView, SHELF_KEY, check_uri, sizes_of};
use crate::db::Database;
use crate::spotify::ServiceError;
use crate::spotify::playlists::Row;

const MAX_SONGS_AT_ONCE: usize = 100;
/// How long to trust the own memory more than Spotify's answer about where a song is.
pub(super) const SETTLES_IN: Duration = Duration::from_secs(120);

const MAX_PICTURE_ADDRESS: usize = 500;

const SONG_IS_GONE: LibraryError =
    LibraryError::InvalidInput("This song is no longer in the playlist");

pub(super) struct MovedSong {
    song_uri: String,
    playlist_uri: String,
    is_in: bool,
    at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Added {
    /// Songs that were not in the playlist yet. The others are not added a second time.
    pub added: usize,
    pub total_songs: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewPlaylist {
    pub playlist: PlaylistCard,
    /// Missing if it could not be read again. The playlist is there all the same.
    pub library: Option<LibraryView>,
}

impl LibraryHub {
    /// Saves songs to Liked Songs, or takes them out.
    pub async fn save_songs(&self, uris: Vec<String>, saved: bool) -> Result<(), LibraryError> {
        check_songs(&uris)?;
        let account = self.connected().await?;
        let _changing = self.changing.lock().await;
        let liked = LIKED_SONGS_URI.to_string();
        self.ask(self.source.save_songs(uris.clone(), saved))
            .await
            .inspect_err(|_| {
                self.rows.forget(&liked);
                self.held.take_out(&uris);
            })?;
        if saved {
            self.held.put_in(&uris);
        } else {
            self.held.take_out(&uris);
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        let mut changed = self.note_liked(uris.clone(), saved, now_ms).await;
        self.rows
            .change(&liked, false, |rows| {
                let before = rows.len();
                if saved {
                    let new = uris
                        .iter()
                        .filter(|uri| rows.iter().all(|row| row.uri != **uri));
                    let new: Vec<Row> = new.map(|uri| new_row(uri, now_ms, None)).collect();
                    rows.splice(0..0, new);
                } else {
                    rows.retain(|row| !uris.contains(&row.uri));
                }
                // A song may already be on the page but not in the last background sync.
                changed = before.abs_diff(rows.len()) as i64;
            })
            .await;
        self.change_library(&account, |library| {
            let changed = if saved { changed } else { -changed };
            library.liked_total = library.liked_total.map(|total| (total + changed).max(0));
        })
        .await;
        Ok(())
    }

    /// Puts an album, an artist or somebody's playlist into the library, or takes it out. The
    /// library is only another one afterwards if it was a playlist.
    pub async fn keep(&self, uri: &str, kept: bool) -> Result<Option<LibraryView>, LibraryError> {
        if check_uri(uri, "playlist").is_ok() {
            return self.keep_playlist(uri, kept).await.map(Some);
        }
        if check_uri(uri, "show").is_ok() || check_uri(uri, "episode").is_ok() {
            self.connected().await?;
            let _changing = self.changing.lock().await;
            self.ask_podcasts(self.source.keep(uri.to_string(), kept))
                .await?;
            self.podcasts.clear();
            self.podcast_searches.clear();
            return Ok(None);
        }
        let is_album = check_uri(uri, "album").is_ok();
        if !is_album {
            check_uri(uri, "artist")?;
        }
        let account = self.connected().await?;
        // Its card goes into the list of what is saved, and says that there is such a thing.
        let (album, artist) = match is_album {
            true => (Some(self.fresh_album(uri).await?.card), None),
            false => (None, Some(self.fresh_artist(uri).await?.card)),
        };
        let _changing = self.changing.lock().await;
        let key = uri.to_string();
        self.ask(self.source.keep(key.clone(), kept))
            .await
            .inspect_err(|_| {
                self.saved.forget(&());
                self.albums.forget(&key);
                self.artists.forget(&key);
            })?;
        self.saved
            .change(&(), false, |saved| {
                saved.albums.retain(|album| album.uri != uri);
                saved.artists.retain(|artist| artist.uri != uri);
                if kept {
                    saved.albums.splice(0..0, album);
                    saved.artists.splice(0..0, artist);
                }
            })
            .await;
        // The page is on the disk as well.
        fn new<T>(value: Arc<T>) -> Found<T> {
            Found {
                value,
                is_new: true,
                is_old: false,
            }
        }
        if is_album {
            let page = self
                .albums
                .change(&key, false, |album| album.is_saved = kept);
            if let Some(page) = page.await {
                self.keep_page(&account, uri, Ok(new(page))).await?;
            }
        } else {
            let page = self
                .artists
                .change(&key, false, |artist| artist.is_saved = kept);
            if let Some(page) = page.await {
                self.keep_page(&account, uri, Ok(new(page))).await?;
            }
        }
        Ok(None)
    }

    /// Only those of others: own ones are made and deleted.
    async fn keep_playlist(&self, uri: &str, kept: bool) -> Result<LibraryView, LibraryError> {
        let changing = self.changing.lock().await;
        let mut known = self.known_library().await?;
        let known_card = card_of(&mut known.library.entries, uri).cloned();
        let is_in = known_card.is_some();
        let card = match known_card {
            Some(card) => card,
            None => self.playlist(uri).await?.card,
        };
        if card.is_own {
            return Err(LibraryError::InvalidInput("This playlist is your own"));
        }
        // A second time it would be in there twice.
        if is_in != kept {
            self.ask(self.source.keep(uri.to_string(), kept))
                .await
                .inspect_err(|_| self.forget_playlist(uri))?;
            self.playlists
                .change(&uri.to_string(), false, |playlist| playlist.is_saved = kept)
                .await;
            let new = LibraryEntry::Playlist(PlaylistCard {
                added_at_ms: Some(chrono::Utc::now().timestamp_millis()),
                ..card
            });
            self.change_library(&known.account, |library| {
                remove_card(&mut library.entries, uri);
                if kept {
                    library.entries.insert(0, new);
                }
            })
            .await;
        }
        drop(changing);
        self.library().await
    }

    /// The songs of an album, a playlist or Liked Songs that can be played, at most `limit`, and
    /// how many there are.
    pub async fn playable_songs(
        &self,
        uri: &str,
        limit: usize,
    ) -> Result<(Vec<String>, usize), LibraryError> {
        let all: Vec<String> = if check_uri(uri, "album").is_ok() {
            let songs = self.fresh_album(uri).await?.songs.into_iter();
            songs
                .filter(|song| song.playable)
                .map(|song| song.uri)
                .collect()
        } else {
            if uri != LIKED_SONGS_URI {
                check_uri(uri, "playlist")?;
            }
            let rows = self.all_rows(uri).await?;
            // Files from somebody's computer are there as well.
            let songs = rows.iter().filter(|row| {
                check_uri(&row.uri, "track").is_ok() || check_uri(&row.uri, "episode").is_ok()
            });
            songs.map(|row| row.uri.clone()).collect()
        };
        let total = all.len();
        Ok((all.into_iter().take(limit).collect(), total))
    }

    /// All songs of a playlist in its order, without those of which it is known that they do not
    /// play.
    pub async fn songs_to_play(&self, uri: &str) -> Result<Vec<String>, LibraryError> {
        let (mut songs, _) = self.playable_songs(uri, usize::MAX).await?;
        let known = self.songs.lock().expect("library songs");
        songs.retain(|uri| known.get(uri).is_none_or(|song| song.playable));
        Ok(songs)
    }

    /// The own playlists with the song in them.
    pub async fn holding(&self, song_uri: &str) -> Result<Vec<String>, LibraryError> {
        check_uri(song_uri, "track").or_else(|_| check_uri(song_uri, "episode"))?;
        self.connected().await?;
        let asked_at = Instant::now();
        let mut held = self.ask(self.source.holding(song_uri.to_string())).await?;
        held.sort();
        held.dedup();
        let mut moved = self.moved_songs.lock().expect("moved songs");
        // Once Spotify confirms a change, subsequent edits on another device count right away.
        moved.retain(|moved| {
            moved.at.elapsed() < SETTLES_IN
                && !(moved.song_uri == song_uri
                    && moved.at <= asked_at
                    && held.contains(&moved.playlist_uri) == moved.is_in)
        });
        for moved in moved.iter().filter(|moved| moved.song_uri == song_uri) {
            held.retain(|uri| *uri != moved.playlist_uri);
            if moved.is_in {
                held.push(moved.playlist_uri.clone());
            }
        }
        Ok(held)
    }

    /// On top of the library, or at the end of `folder`.
    pub async fn create_playlist(
        &self,
        name: &str,
        folder: Option<&str>,
    ) -> Result<NewPlaylist, LibraryError> {
        let name = clean_name(name)?;
        let account = self.connected().await?;
        let playlist = {
            let _changing = self.changing.lock().await;
            let playlist = self
                .ask(self.source.create_playlist(name))
                .await
                .inspect_err(|_| self.library.forget(&()))?;
            self.change_library(&account, |library| {
                if card_of(&mut library.entries, &playlist.uri).is_none() {
                    let entry = LibraryEntry::Playlist(playlist.clone());
                    library.entries.insert(0, entry);
                }
            })
            .await;
            playlist
        };
        let library = match folder {
            Some(folder) => self.move_entry(&playlist.uri, Some(folder), None, false).await,
            None => self.library().await,
        };
        // The playlist is made. Where it stands is not worth an error.
        let library = match library {
            Ok(library) => Some(library),
            Err(err) => {
                log::warn!("Could not put the new playlist into its folder: {err}");
                self.library().await.ok()
            }
        };
        Ok(NewPlaylist { playlist, library })
    }

    pub async fn rename_playlist(
        &self,
        uri: &str,
        name: &str,
    ) -> Result<LibraryView, LibraryError> {
        check_uri(uri, "playlist")?;
        let name = clean_name(name)?;
        let account = self.connected().await?;
        {
            let _changing = self.changing.lock().await;
            self.ask(self.source.rename_playlist(uri.to_string(), name.clone()))
                .await
                .inspect_err(|_| self.forget_playlist(uri))?;
            self.playlists
                .change(&uri.to_string(), false, |playlist| {
                    playlist.card.name.clone_from(&name);
                })
                .await;
            self.change_library(&account, |library| {
                if let Some(card) = card_of(&mut library.entries, uri) {
                    card.name.clone_from(&name);
                }
            })
            .await;
        }
        self.library().await
    }

    /// Turns Mix on or off.
    pub async fn mix_playlist(&self, uri: &str, is_mixed: bool) -> Result<(), LibraryError> {
        // Spotify also says yes to those who may not, and then nothing changes.
        let playlist = self.playlist(uri).await?;
        let Some(mode) = playlist.mix_mode else {
            return Err(ServiceError::NotAllowed.into());
        };
        let _changing = self.changing.lock().await;
        self.ask(self.source.mix_playlist(uri.to_string(), is_mixed, mode))
            .await
            .inspect_err(|_| self.playlists.forget(&uri.to_string()))?;
        self.playlists
            .change(&uri.to_string(), false, |playlist| {
                playlist.is_mixed = Some(is_mixed);
            })
            .await;
        Ok(())
    }

    /// Only own ones: for those of others it would mean to stop following them.
    pub async fn delete_playlist(&self, uri: &str) -> Result<LibraryView, LibraryError> {
        check_uri(uri, "playlist")?;
        let mut known = self.known_library().await?;
        if !card_of(&mut known.library.entries, uri).is_some_and(|card| card.is_own) {
            return Err(LibraryError::InvalidInput(
                "Only playlists of your own can be deleted",
            ));
        }
        {
            let _changing = self.changing.lock().await;
            self.ask(self.source.delete_playlist(uri.to_string()))
                .await
                .inspect_err(|_| self.forget_playlist(uri))?;
            self.rows.forget(&uri.to_string());
            self.playlists.forget(&uri.to_string());
            self.moved_songs
                .lock()
                .expect("moved songs")
                .retain(|moved| moved.playlist_uri != uri);
            self.held.forget_known();
            self.change_library(&known.account, |library| {
                remove_card(&mut library.entries, uri);
            })
            .await;
        }
        let forgotten = self.change_shelf(&known.account, |shelf| {
            shelf.forget(uri);
            Ok(())
        });
        if let Err(err) = forgotten.await {
            // It is not shown without a playlist behind it.
            log::warn!("Could not take the deleted playlist out of the arrangement: {err}");
        }
        self.library().await
    }

    /// Adds the songs that are not in the playlist yet.
    pub async fn add_songs(&self, uri: &str, songs: Vec<String>) -> Result<Added, LibraryError> {
        check_uri(uri, "playlist")?;
        check_songs(&songs)?;
        let account = self.connected().await?;
        let _changing = self.changing.lock().await;
        // A second press can arrive before Spotify shows our own successful addition.
        let recent: HashSet<_> = self
            .moved_songs
            .lock()
            .expect("moved songs")
            .iter()
            .filter(|m| m.playlist_uri == uri && m.is_in && m.at.elapsed() < SETTLES_IN)
            .map(|m| m.song_uri.clone())
            .collect();
        if songs.iter().all(|song| recent.contains(song))
            && let Some(rows) = self.rows.current_or_guess(&uri.to_string())
        {
            return Ok(Added {
                added: 0,
                total_songs: rows.len(),
            });
        }
        let rows = self.fresh_rows(uri).await?;
        let mut present: HashSet<_> = rows.iter().map(|row| row.uri.as_str()).collect();
        let new: Vec<_> = songs
            .iter()
            .filter(|song| !recent.contains(*song) && present.insert(song.as_str()))
            .cloned()
            .collect();
        let total_songs = rows.len() + new.len();
        if new.is_empty() {
            self.note_songs(&account, uri, &songs, true, total_songs)
                .await;
            return Ok(Added {
                added: 0,
                total_songs,
            });
        }
        self.ask(self.source.add_songs(uri.to_string(), new.clone()))
            .await
            .inspect_err(|_| {
                self.forget_playlist(uri);
                self.held.take_out(&new);
            })?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        // Spotify gives every row an id of its own, which is not known yet.
        self.rows
            .change(&uri.to_string(), true, |rows| {
                rows.extend(new.iter().map(|song| new_row(song, now_ms, Some(&account))));
            })
            .await;
        self.note_songs(&account, uri, &new, true, total_songs)
            .await;
        Ok(Added {
            added: new.len(),
            total_songs,
        })
    }

    /// Takes one row out of the playlist, or every copy of the song. Says how many songs are left.
    pub async fn remove_song(
        &self,
        uri: &str,
        song_uri: &str,
        row_id: Option<&str>,
    ) -> Result<usize, LibraryError> {
        check_uri(uri, "playlist")?;
        let account = self.connected().await?;
        let _changing = self.changing.lock().await;
        let is_picked = |row: &Row| {
            row.uri == song_uri && (row_id.is_none() || row.row_id.as_deref() == row_id)
        };
        let rows = if row_id.is_none() {
            // The picker means every copy, including rows added on another device.
            self.fresh_rows(uri).await?
        } else {
            self.rows_with(uri, |rows| rows.iter().any(is_picked))
                .await?
        };
        let picked: Vec<Row> = rows.iter().filter(|row| is_picked(row)).cloned().collect();
        let song = [song_uri.to_string()];
        if picked.is_empty() {
            if row_id.is_none() {
                self.note_songs(&account, uri, &song, false, rows.len())
                    .await;
            }
            return Ok(rows.len());
        }
        self.ask(self.source.remove_rows(uri.to_string(), picked))
            .await
            .inspect_err(|_| {
                self.forget_playlist(uri);
                self.held.take_out(&song);
            })?;
        self.rows
            .change(&uri.to_string(), false, |rows| {
                rows.retain(|row| !is_picked(row));
            })
            .await;
        let left: Vec<&Row> = rows.iter().filter(|row| !is_picked(row)).collect();
        let is_still_in = left.iter().any(|row| row.uri == song_uri);
        self.note_songs(&account, uri, &song, is_still_in, left.len())
            .await;
        Ok(left.len())
    }

    /// Puts a row in front of another one, or to the end.
    pub async fn move_song(
        &self,
        uri: &str,
        row_id: &str,
        before: Option<&str>,
    ) -> Result<(), LibraryError> {
        check_uri(uri, "playlist")?;
        self.connected().await?;
        if before == Some(row_id) {
            return Ok(());
        }
        let _changing = self.changing.lock().await;
        let place = |rows: &[Row], id: &str| {
            rows.iter()
                .position(|row| row.row_id.as_deref() == Some(id))
        };
        let has_all = |rows: &[Row]| {
            place(rows, row_id).is_some() && before.is_none_or(|id| place(rows, id).is_some())
        };
        let rows = self.rows_with(uri, has_all).await?;
        let from = place(&rows, row_id).ok_or(SONG_IS_GONE)?;
        let to = match before {
            Some(before) => place(&rows, before).ok_or(SONG_IS_GONE)?,
            None => rows.len(),
        };
        if to == from + 1 {
            return Ok(());
        }
        let row = rows[from].clone();
        self.ask(
            self.source
                .move_row(uri.to_string(), row, rows.get(to).cloned()),
        )
        .await
        .inspect_err(|_| self.forget_playlist(uri))?;
        self.rows
            .change(&uri.to_string(), false, |rows| {
                if let Some(from) = place(rows, row_id) {
                    let row = rows.remove(from);
                    let to = before.and_then(|before| place(rows, before));
                    rows.insert(to.unwrap_or(rows.len()), row);
                }
            })
            .await;
        Ok(())
    }

    /// Save and Undo both require the order the listener saw. Never overwrite an intervening edit.
    pub async fn arrange_songs(
        &self,
        uri: &str,
        expected: &[String],
        row_ids: &[String],
    ) -> Result<(), LibraryError> {
        check_uri(uri, "playlist")?;
        self.connected().await?;
        let _changing = self.changing.lock().await;
        let rows = self.fresh_rows(uri).await?;
        let matches = |ids: &[String]| rows.iter().map(|row| row.row_id.as_ref()).eq(ids.iter().map(Some));
        if !matches(expected) {
            return Err(LibraryError::InvalidInput(
                "The playlist changed on another device. Check the refreshed order and try again",
            ));
        }
        if matches(row_ids) {
            return Ok(());
        }
        let mut by_id: HashMap<_, _> = expected.iter().zip(rows.iter()).collect();
        let invalid = || LibraryError::InvalidInput("Choose each row of the playlist once");
        if by_id.len() != rows.len() || row_ids.len() != rows.len() {
            return Err(invalid());
        }
        let arranged = row_ids.iter()
            .map(|id| by_id.remove(id).cloned().ok_or_else(invalid))
            .collect::<Result<Vec<_>, _>>()?;
        self.ask(self.source.arrange_rows(uri.to_string(), arranged.clone()))
            .await
            .inspect_err(|_| self.forget_playlist(uri))?;
        self.rows
            .change(&uri.to_string(), false, |rows| *rows = arranged)
            .await;
        Ok(())
    }

    /// Says the id of the new folder as well.
    pub async fn create_folder(
        &self,
        name: &str,
        before: Option<&str>,
    ) -> Result<(String, LibraryView), LibraryError> {
        self.rearrange(|shelf, entries, _| shelf.create_folder(entries, name, before))
            .await
    }

    pub async fn rename_folder(&self, id: &str, name: &str) -> Result<LibraryView, LibraryError> {
        let ((), library) = self
            .rearrange(|shelf, entries, _| shelf.rename_folder(entries, id, name))
            .await?;
        Ok(library)
    }

    /// The playlists in it stay in the library.
    pub async fn delete_folder(&self, id: &str) -> Result<LibraryView, LibraryError> {
        let ((), library) = self
            .rearrange(|shelf, entries, _| shelf.delete_folder(entries, id))
            .await?;
        Ok(library)
    }

    /// Puts a playlist (by its address) or a folder (by its id) into `folder` or onto the top
    /// level, in front of `before` or at the end. When `unpin` is true, also takes the pin off
    /// atomically in the same arrangement write.
    pub async fn move_entry(
        &self,
        item: &str,
        folder: Option<&str>,
        before: Option<&str>,
        unpin: bool,
    ) -> Result<LibraryView, LibraryError> {
        let ((), library) = self
            .rearrange(|shelf, entries, spotify_pins| {
                shelf.move_to(entries, item, folder, before)?;
                if unpin {
                    shelf.unpin(entries, spotify_pins, item);
                }
                Ok(())
            })
            .await?;
        Ok(library)
    }

    /// Pins a playlist of anyone, in front of `before` or below the others. `fallback` is what the
    /// page it was pinned from knows about one that Spotify does not show.
    pub async fn pin(
        &self,
        uri: &str,
        fallback: Option<PlaylistCard>,
        before: Option<&str>,
    ) -> Result<LibraryView, LibraryError> {
        check_uri(uri, "playlist")?;
        let fallback = fallback.map(told_card).transpose()?;
        let mut known = self.known_library().await?;
        let card = match card_of(&mut known.library.entries, uri) {
            Some(card) => card.clone(),
            None => match (self.playlist(uri).await, fallback) {
                (Ok(playlist), _) => playlist.card,
                (Err(_), Some(card)) => card,
                (Err(err), None) => return Err(err),
            },
        };
        let ((), library) = self
            .rearrange(|shelf, entries, spotify_pins| shelf.pin(entries, spotify_pins, card, before))
            .await?;
        Ok(library)
    }

    pub async fn unpin(&self, uri: &str) -> Result<LibraryView, LibraryError> {
        let ((), library) = self
            .rearrange(|shelf, entries, spotify_pins| {
                shelf.unpin(entries, spotify_pins, uri);
                Ok(())
            })
            .await?;
        Ok(library)
    }

    /// Keeps the name and the cover of a pinned playlist current.
    pub(super) async fn update_pin(&self, account: &str, card: &PlaylistCard) {
        let is_new = match self.shelf(account).await {
            Ok(mut shelf) => shelf.update_pin(card),
            Err(_) => false,
        };
        if is_new {
            let updated = self.change_shelf(account, |shelf| {
                shelf.update_pin(card);
                Ok(())
            });
            if let Err(err) = updated.await {
                log::warn!("Could not update a pinned playlist: {err}");
            }
        }
    }

    /// Changes the arrangement and shows the library in it.
    async fn rearrange<T>(
        &self,
        change: impl FnOnce(&mut Shelf, &[LibraryEntry], &[String]) -> Result<T, LibraryError>,
    ) -> Result<(T, LibraryView), LibraryError> {
        let known = self.known_library().await?;
        let (answer, shelf) = self
            .change_shelf(&known.account, |shelf| {
                let answer = change(shelf, &known.library.entries, &known.spotify_pins)?;
                Ok((answer, shelf.clone()))
            })
            .await?;
        self.source.arranged();
        Ok((answer, known.arranged(&shelf)))
    }

    /// Reads the arrangement, changes it and writes it, with nobody in between.
    async fn change_shelf<T>(
        &self,
        account: &str,
        change: impl FnOnce(&mut Shelf) -> Result<T, LibraryError>,
    ) -> Result<T, LibraryError> {
        let _writing = self.disk.lock().await;
        // Until bside is connected, the library on the screen is the last known one, and that can
        // be arranged as well.
        let is_nobodys = self.account.lock().expect("library account").is_none();
        if !is_nobodys && !self.is_for(account) {
            return Err(LibraryError::NotConnected);
        }
        let not_kept = |err: anyhow::Error| {
            log::warn!("Could not change the arrangement of the library: {err:#}");
            LibraryError::NotKept
        };
        let mut shelf = self.shelf(account).await.map_err(not_kept)?;
        let before = shelf.clone();
        let answer = change(&mut shelf)?;
        if shelf == before {
            return Ok(answer);
        }
        let db_path = self.db_path.clone();
        let key = format!("{SHELF_KEY}{account}");
        let persisted = shelf.clone();
        tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.set_setting_json(&key, &persisted)
        })
        .await
        .map_err(anyhow::Error::from)
        .flatten()
        .map_err(not_kept)?;
        self.shelves
            .write()
            .expect("library shelves")
            .insert(account.to_string(), shelf);
        self.shelf_gen
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        Ok(answer)
    }

    async fn fresh_rows(&self, uri: &str) -> Result<Arc<Vec<Row>>, LibraryError> {
        self.rows
            .refresh(uri.to_string(), || {
                self.ask(self.source.rows(uri.to_string()))
            })
            .await
    }

    /// The rows of a playlist, read again if what is remembered does not fit any more.
    async fn rows_with(
        &self,
        uri: &str,
        fits: impl Fn(&[Row]) -> bool,
    ) -> Result<Arc<Vec<Row>>, LibraryError> {
        let rows = self.all_rows(uri).await?;
        if fits(&rows) {
            return Ok(rows);
        }
        self.rows.forget(&uri.to_string());
        self.all_rows(uri).await
    }

    /// After a change that failed, or perhaps did not.
    fn forget_playlist(&self, uri: &str) {
        self.rows.forget(&uri.to_string());
        self.playlists.forget(&uri.to_string());
        self.library.forget(&());
    }

    async fn note_songs(
        &self,
        account: &str,
        uri: &str,
        songs: &[String],
        is_in: bool,
        total_songs: usize,
    ) {
        if is_in {
            self.held.put_in(songs);
        } else {
            self.held.take_out(songs);
        }
        {
            let mut moved = self.moved_songs.lock().expect("moved songs");
            moved.retain(|moved| {
                moved.at.elapsed() < SETTLES_IN
                    && !(moved.playlist_uri == uri && songs.contains(&moved.song_uri))
            });
            moved.extend(songs.iter().map(|song| MovedSong {
                song_uri: song.clone(),
                playlist_uri: uri.to_string(),
                is_in,
                at: Instant::now(),
            }));
        }
        let total = i64::try_from(total_songs).ok();
        self.playlists
            .change(&uri.to_string(), false, |playlist| {
                playlist.card.total_songs = total;
            })
            .await;
        self.change_library(account, |library| {
            if let Some(card) = card_of(&mut library.entries, uri) {
                card.total_songs = total;
            }
        })
        .await;
    }

    async fn change_library(&self, account: &str, change: impl FnOnce(&mut Library)) {
        if let Some(fetched) = self
            .library
            .change(&(), false, |fetched| change(&mut fetched.library))
            .await
        {
            *self.sizes.lock().expect("library sizes") = sizes_of(&fetched.library);
            self.keep_library(account, &fetched.library, &fetched.spotify_pins)
                .await;
        }
    }

    /// How many of them that was news for.
    async fn note_liked(&self, uris: Vec<String>, saved: bool, now_ms: i64) -> i64 {
        let db_path = self.db_path.clone();
        let noted = tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.change_liked_tracks(&uris, saved, now_ms)
        });
        match noted.await {
            Ok(Ok(changed)) => i64::try_from(changed).unwrap_or(0),
            Ok(Err(err)) => {
                log::warn!("Could not note what is in Liked Songs: {err:#}");
                0
            }
            Err(_) => 0,
        }
    }
}

fn check_songs(uris: &[String]) -> Result<(), LibraryError> {
    if uris.is_empty() || uris.len() > MAX_SONGS_AT_ONCE {
        return Err(LibraryError::InvalidInput("Choose between 1 and 100 songs"));
    }
    uris.iter().try_for_each(|uri| check_uri(uri, "track"))
}

/// What a page says about a playlist: nobody has looked at it yet, and everyone sees it later.
fn told_card(card: PlaylistCard) -> Result<PlaylistCard, LibraryError> {
    Ok(PlaylistCard {
        name: clean_name(&card.name)?,
        image_url: card.image_url.filter(|url| is_known_picture(url)),
        ..card
    })
}

/// Pictures from Spotify, and those bside has itself.
fn is_known_picture(raw: &str) -> bool {
    if raw.len() > MAX_PICTURE_ADDRESS {
        return false;
    }
    if raw.starts_with('/') {
        return !raw.starts_with("//") && !raw.contains('\\');
    }
    Url::parse(raw).is_ok_and(|url| {
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url
                .host_str()
                .is_some_and(|host| host.ends_with(".scdn.co") || host.ends_with(".spotifycdn.com"))
    })
}

fn new_row(uri: &str, added_at_ms: i64, account: Option<&str>) -> Row {
    Row {
        uri: uri.to_string(),
        added_at_ms: Some(added_at_ms),
        added_by: account.map(str::to_string),
        row_id: None,
        blended_for: Vec::new(),
    }
}

fn card_of<'a>(entries: &'a mut [LibraryEntry], uri: &str) -> Option<&'a mut PlaylistCard> {
    entries.iter_mut().find_map(|entry| match entry {
        LibraryEntry::Playlist(card) if card.uri == uri => Some(card),
        LibraryEntry::Playlist(_) => None,
        LibraryEntry::Folder { entries, .. } => card_of(entries, uri),
    })
}

fn remove_card(entries: &mut Vec<LibraryEntry>, uri: &str) {
    entries.retain_mut(|entry| match entry {
        LibraryEntry::Playlist(card) => card.uri != uri,
        LibraryEntry::Folder { entries, .. } => {
            remove_card(entries, uri);
            true
        }
    });
}
