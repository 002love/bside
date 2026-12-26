//! bside's own arrangement of the library: folders, their order, and what is pinned.
//!
//! Until somebody changes something, the library stands as it does in Spotify. The first change
//! takes that over, and from then on the arrangement is bside's own. Spotify only says which
//! playlists there are: new ones show up at the top, and the place of one that is gone is kept,
//! so that nothing is lost if Spotify leaves something out for a day.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::LibraryError;
use super::model::{LibraryEntry, PlaylistCard};

const MAX_NAME: usize = 100;
const MAX_FOLDERS: usize = 300;
const MAX_PINS: usize = 100;

const GONE: LibraryError = LibraryError::InvalidInput("This is no longer in your library");

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Shelf {
    /// `None` as long as the library stands as it does in Spotify.
    places: Option<Vec<Place>>,
    /// The first one is on top. The cards are kept because not all of them are in the library.
    #[serde(default)]
    pins: Vec<PlaylistCard>,
    /// `true` once pins were changed in bside (even if all were later unpinned). Until then, an
    /// empty `pins` mirrors what is pinned in Spotify.
    #[serde(default)]
    pins_own: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Place {
    /// By its address.
    Playlist(String),
    Folder {
        id: String,
        name: String,
        places: Vec<Place>,
    },
}

impl Place {
    /// What a request calls it: the address of a playlist, or the id of a folder.
    fn key(&self) -> &str {
        match self {
            Self::Playlist(uri) => uri,
            Self::Folder { id, .. } => id,
        }
    }
}

impl Shelf {
    /// The library in this arrangement.
    pub fn arrange(&self, entries: Vec<LibraryEntry>) -> Vec<LibraryEntry> {
        if self.places.is_none() {
            return entries;
        }
        let places = self.settled(&entries);
        let mut cards = HashMap::new();
        take_cards(entries, &mut cards);
        show(places, &mut cards)
    }

    fn has_own_pins(&self) -> bool {
        self.pins_own || !self.pins.is_empty()
    }

    /// Takes over Spotify's pins so subsequent pin/unpin edits belong to bside.
    fn own_pins(&mut self, entries: &[LibraryEntry], spotify_pins: &[String]) {
        if self.has_own_pins() {
            self.pins_own = true;
            return;
        }
        self.pins = resolve_spotify_pins(entries, spotify_pins);
        self.pins_own = true;
    }

    /// The pinned playlists, as the library knows them now. `is_current` says that `entries` are
    /// what Spotify has right now: then an own playlist that is not there has been deleted.
    pub fn pinned(
        &self,
        entries: &[LibraryEntry],
        spotify_pins: &[String],
        is_current: bool,
    ) -> Vec<PlaylistCard> {
        if !self.has_own_pins() {
            return resolve_spotify_pins(entries, spotify_pins);
        }
        let mut playlists = Vec::new();
        LibraryEntry::playlists(entries, &mut playlists);
        self.pins
            .iter()
            .filter_map(|pin| {
                let known = playlists.iter().find(|playlist| playlist.uri == pin.uri);
                match known {
                    Some(card) => Some((*card).clone()),
                    None if pin.is_own && is_current => None,
                    None => Some(pin.clone()),
                }
            })
            .collect()
    }

    pub fn create_folder(
        &mut self,
        entries: &[LibraryEntry],
        name: &str,
        before: Option<&str>,
    ) -> Result<String, LibraryError> {
        let name = clean_name(name)?;
        let places = self.own_places(entries);
        if count_folders(places) >= MAX_FOLDERS {
            return Err(LibraryError::InvalidInput("There are too many folders"));
        }
        let mut number = chrono::Utc::now().timestamp_millis();
        while list_of(places, Some(&format!("bside-{number}"))).is_some() {
            number += 1;
        }
        let id = format!("bside-{number}");
        let folder = Place::Folder {
            id: id.clone(),
            name,
            places: Vec::new(),
        };
        // A new one is on top unless somebody says where it goes.
        let index = match before {
            Some(before) => index_of(places, before).ok_or(GONE)?,
            None => 0,
        };
        places.insert(index, folder);
        Ok(id)
    }

    pub fn rename_folder(
        &mut self,
        entries: &[LibraryEntry],
        id: &str,
        name: &str,
    ) -> Result<(), LibraryError> {
        let new_name = clean_name(name)?;
        match find(self.own_places(entries), id) {
            Some(Place::Folder { name, .. }) => {
                *name = new_name;
                Ok(())
            }
            _ => Err(GONE),
        }
    }

    /// What was in it stays where the folder was.
    pub fn delete_folder(
        &mut self,
        entries: &[LibraryEntry],
        id: &str,
    ) -> Result<(), LibraryError> {
        let places = self.own_places(entries);
        let list = list_with(places, id).ok_or(GONE)?;
        let index = index_of(list, id).ok_or(GONE)?;
        if !matches!(list[index], Place::Folder { .. }) {
            return Err(GONE);
        }
        if let Place::Folder { places, .. } = list.remove(index) {
            list.splice(index..index, places);
        }
        Ok(())
    }

    /// Puts a playlist or a folder into `folder`, or onto the top level, in front of `before` or at
    /// the end.
    pub fn move_to(
        &mut self,
        entries: &[LibraryEntry],
        item: &str,
        folder: Option<&str>,
        before: Option<&str>,
    ) -> Result<(), LibraryError> {
        if before == Some(item) {
            return Ok(());
        }
        let mut places = self.own_places(entries).clone();
        let list = list_with(&mut places, item).ok_or(GONE)?;
        let index = index_of(list, item).ok_or(GONE)?;
        let place = list.remove(index);
        // A folder that would go into itself is not there any more.
        let list = list_of(&mut places, folder).ok_or(match folder == Some(item) {
            true => LibraryError::InvalidInput("A folder cannot go into itself"),
            false => GONE,
        })?;
        let index = match before {
            Some(before) => index_of(list, before).ok_or(GONE)?,
            None => list.len(),
        };
        list.insert(index, place);
        self.places = Some(places);
        Ok(())
    }

    /// Pinning one again moves it.
    pub fn pin(
        &mut self,
        entries: &[LibraryEntry],
        spotify_pins: &[String],
        card: PlaylistCard,
        before: Option<&str>,
    ) -> Result<(), LibraryError> {
        self.own_pins(entries, spotify_pins);
        if before == Some(card.uri.as_str()) {
            return Ok(());
        }
        let was_pinned = self.remove_pin(&card.uri);
        if !was_pinned && self.pins.len() >= MAX_PINS {
            return Err(LibraryError::InvalidInput(
                "There are too many pinned playlists",
            ));
        }
        let index = before
            .and_then(|before| self.pins.iter().position(|pin| pin.uri == before))
            .unwrap_or(self.pins.len());
        self.pins.insert(index, card);
        Ok(())
    }

    /// Whether it was pinned.
    pub fn unpin(
        &mut self,
        entries: &[LibraryEntry],
        spotify_pins: &[String],
        uri: &str,
    ) -> bool {
        self.own_pins(entries, spotify_pins);
        self.remove_pin(uri)
    }

    fn remove_pin(&mut self, uri: &str) -> bool {
        let before = self.pins.len();
        self.pins.retain(|pin| pin.uri != uri);
        self.pins.len() < before
    }

    /// Takes over what is known now about a pinned playlist. Says whether that is new.
    pub fn update_pin(&mut self, card: &PlaylistCard) -> bool {
        match self.pins.iter_mut().find(|pin| pin.uri == card.uri) {
            Some(pin) if pin != card => {
                pin.clone_from(card);
                true
            }
            _ => false,
        }
    }

    /// Forgets a playlist that was deleted here.
    pub fn forget(&mut self, uri: &str) {
        self.remove_pin(uri);
        if let Some(places) = &mut self.places
            && let Some(list) = list_with(places, uri)
        {
            list.retain(|place| place.key() != uri);
        }
    }

    /// The places to change: from here on they are bside's own.
    fn own_places(&mut self, entries: &[LibraryEntry]) -> &mut Vec<Place> {
        let settled = self.settled(entries);
        self.places.insert(settled)
    }

    /// All places, with one for every playlist that has none yet.
    fn settled(&self, entries: &[LibraryEntry]) -> Vec<Place> {
        let mut known = HashSet::new();
        let Some(places) = &self.places else {
            return places_of(entries, &mut known);
        };
        let mut places = places.clone();
        note_playlists(&places, &mut known);
        let mut new = Vec::new();
        settle(entries, None, &mut places, &mut known, &mut new);
        places.splice(0..0, new);
        places
    }
}

/// Finds a place for the playlists that are not `known`. One in a folder that bside has too goes on
/// top of that folder, all others to the `new` ones.
fn settle(
    entries: &[LibraryEntry],
    folder: Option<&str>,
    places: &mut Vec<Place>,
    known: &mut HashSet<String>,
    new: &mut Vec<Place>,
) {
    let has_place = folder.is_some_and(|id| list_of(places, Some(id)).is_some());
    let mut here = Vec::new();
    for entry in entries {
        match entry {
            LibraryEntry::Playlist(card) => {
                if known.insert(card.uri.clone()) {
                    let list = if has_place { &mut here } else { &mut *new };
                    list.push(Place::Playlist(card.uri.clone()));
                }
            }
            LibraryEntry::Folder { id, entries, .. } => {
                settle(entries, Some(id), places, known, new);
            }
        }
    }
    if let Some(list) = folder.and_then(|id| list_of(places, Some(id))) {
        list.splice(0..0, here);
    }
}

fn places_of(entries: &[LibraryEntry], known: &mut HashSet<String>) -> Vec<Place> {
    entries
        .iter()
        .filter_map(|entry| match entry {
            LibraryEntry::Playlist(card) => known
                .insert(card.uri.clone())
                .then(|| Place::Playlist(card.uri.clone())),
            LibraryEntry::Folder { id, name, entries } => Some(Place::Folder {
                id: id.clone(),
                name: name.clone(),
                places: places_of(entries, known),
            }),
        })
        .collect()
}

fn note_playlists(places: &[Place], known: &mut HashSet<String>) {
    for place in places {
        match place {
            Place::Playlist(uri) => {
                known.insert(uri.clone());
            }
            Place::Folder { places, .. } => note_playlists(places, known),
        }
    }
}

fn count_folders(places: &[Place]) -> usize {
    places
        .iter()
        .map(|place| match place {
            Place::Playlist(_) => 0,
            Place::Folder { places, .. } => 1 + count_folders(places),
        })
        .sum()
}

fn index_of(places: &[Place], key: &str) -> Option<usize> {
    places.iter().position(|place| place.key() == key)
}

fn find<'a>(places: &'a mut Vec<Place>, key: &str) -> Option<&'a mut Place> {
    let list = list_with(places, key)?;
    let index = index_of(list, key)?;
    list.get_mut(index)
}

/// The list that something is in, on whatever level.
fn list_with<'a>(places: &'a mut Vec<Place>, key: &str) -> Option<&'a mut Vec<Place>> {
    if index_of(places, key).is_some() {
        return Some(places);
    }
    places.iter_mut().find_map(|place| match place {
        Place::Folder { places, .. } => list_with(places, key),
        Place::Playlist(_) => None,
    })
}

/// The list inside a folder, or the top level.
fn list_of<'a>(places: &'a mut Vec<Place>, folder: Option<&str>) -> Option<&'a mut Vec<Place>> {
    let Some(folder) = folder else {
        return Some(places);
    };
    match find(places, folder)? {
        Place::Folder { places, .. } => Some(places),
        Place::Playlist(_) => None,
    }
}

fn take_cards(entries: Vec<LibraryEntry>, cards: &mut HashMap<String, PlaylistCard>) {
    for entry in entries {
        match entry {
            LibraryEntry::Playlist(card) => {
                cards.insert(card.uri.clone(), card);
            }
            LibraryEntry::Folder { entries, .. } => take_cards(entries, cards),
        }
    }
}

/// Playlists without a card are gone and leave no gap.
fn show(places: Vec<Place>, cards: &mut HashMap<String, PlaylistCard>) -> Vec<LibraryEntry> {
    places
        .into_iter()
        .filter_map(|place| match place {
            Place::Playlist(uri) => cards.remove(&uri).map(LibraryEntry::Playlist),
            Place::Folder { id, name, places } => Some(LibraryEntry::Folder {
                id,
                name,
                entries: show(places, cards),
            }),
        })
        .collect()
}

fn resolve_spotify_pins(entries: &[LibraryEntry], spotify_pins: &[String]) -> Vec<PlaylistCard> {
    if spotify_pins.is_empty() {
        return Vec::new();
    }
    let mut playlists = Vec::new();
    LibraryEntry::playlists(entries, &mut playlists);
    let mut seen = HashSet::new();
    spotify_pins
        .iter()
        .filter_map(|uri| {
            if !seen.insert(uri.as_str()) {
                return None;
            }
            playlists
                .iter()
                .find(|playlist| playlist.uri == *uri)
                .map(|card| (*card).clone())
        })
        .take(MAX_PINS)
        .collect()
}

/// Names of folders and playlists. One line, and not endless.
pub(super) fn clean_name(name: &str) -> Result<String, LibraryError> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(LibraryError::InvalidInput("Give it a name first"));
    }
    Ok(name.chars().take(MAX_NAME).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(name: &str) -> PlaylistCard {
        PlaylistCard {
            uri: format!("spotify:playlist:{name}"),
            name: name.to_string(),
            image_url: None,
            owner: None,
            total_songs: Some(3),
            is_own: true,
            can_edit: true,
            added_at_ms: None,
            is_blend: false,
        }
    }

    fn playlist(name: &str) -> LibraryEntry {
        LibraryEntry::Playlist(card(name))
    }

    fn folder(id: &str, entries: Vec<LibraryEntry>) -> LibraryEntry {
        LibraryEntry::Folder {
            id: id.to_string(),
            name: id.to_uppercase(),
            entries,
        }
    }

    fn uri(name: &str) -> String {
        format!("spotify:playlist:{name}")
    }

    /// `a WORK(b c) d`
    fn text(entries: &[LibraryEntry]) -> String {
        let words: Vec<String> = entries
            .iter()
            .map(|entry| match entry {
                LibraryEntry::Playlist(card) => card.name.clone(),
                LibraryEntry::Folder { name, entries, .. } => format!("{name}({})", text(entries)),
            })
            .collect();
        words.join(" ")
    }

    fn spotify() -> Vec<LibraryEntry> {
        vec![
            playlist("a"),
            folder("work", vec![playlist("b"), playlist("c")]),
            playlist("d"),
        ]
    }

    #[test]
    fn the_library_stands_as_in_spotify_until_something_is_moved() {
        let mut shelf = Shelf::default();
        assert_eq!(text(&shelf.arrange(spotify())), "a WORK(b c) d");
        let mut other = spotify();
        other.swap(0, 2);
        assert_eq!(text(&shelf.arrange(other.clone())), "d WORK(b c) a");

        shelf
            .move_to(&spotify(), &uri("d"), Some("work"), Some(&uri("c")))
            .expect("move");
        assert_eq!(text(&shelf.arrange(spotify())), "a WORK(b d c)");
        // What Spotify does with its order no longer matters.
        assert_eq!(text(&shelf.arrange(other)), "a WORK(b d c)");
    }

    #[test]
    fn playlists_come_and_go_with_spotify() {
        let mut shelf = Shelf::default();
        shelf
            .move_to(&spotify(), &uri("d"), None, Some(&uri("a")))
            .expect("move");
        assert_eq!(text(&shelf.arrange(spotify())), "d a WORK(b c)");

        let mut grown = spotify();
        grown.push(playlist("new"));
        grown.push(folder("other", vec![playlist("newer")]));
        let LibraryEntry::Folder { entries, .. } = &mut grown[1] else {
            panic!("a folder");
        };
        entries.push(playlist("at work"));
        assert_eq!(
            text(&shelf.arrange(grown)),
            "new newer d a WORK(at work b c)"
        );

        // One that is left out for a while keeps its place.
        assert_eq!(text(&shelf.arrange(vec![playlist("a")])), "a WORK()");
        shelf
            .rename_folder(&[playlist("a")], "work", "Job")
            .expect("rename");
        assert_eq!(text(&shelf.arrange(spotify())), "d a Job(b c)");
        shelf.forget(&uri("c"));
        assert_eq!(text(&shelf.arrange(spotify())), "d a Job(c b)");
    }

    #[test]
    fn folders_are_made_filled_and_taken_apart() {
        let mut shelf = Shelf::default();
        let night = shelf
            .create_folder(&spotify(), "  Late   night ", Some("work"))
            .expect("folder");
        assert_eq!(
            text(&shelf.arrange(spotify())),
            "a Late night() WORK(b c) d"
        );
        shelf
            .move_to(&spotify(), "work", Some(&night), None)
            .expect("move");
        shelf
            .move_to(&spotify(), &uri("a"), Some("work"), None)
            .expect("move");
        assert_eq!(text(&shelf.arrange(spotify())), "Late night(WORK(b c a)) d");

        // Neither into itself nor into what is inside of it, and nothing gets lost trying.
        for target in [night.as_str(), "work"] {
            assert!(
                shelf
                    .move_to(&spotify(), &night, Some(target), None)
                    .is_err()
            );
        }
        assert_eq!(text(&shelf.arrange(spotify())), "Late night(WORK(b c a)) d");

        let second = shelf
            .create_folder(&spotify(), "Two", None)
            .expect("folder");
        assert_ne!(second, night);
        shelf.delete_folder(&spotify(), &second).expect("delete");
        shelf.delete_folder(&spotify(), "work").expect("delete");
        assert_eq!(text(&shelf.arrange(spotify())), "Late night(b c a) d");
        assert!(shelf.delete_folder(&spotify(), &uri("d")).is_err());
        assert!(shelf.rename_folder(&spotify(), "gone", "Name").is_err());
        assert!(shelf.create_folder(&spotify(), "  ", None).is_err());
    }

    #[test]
    fn anything_can_be_pinned_and_own_ones_go_when_they_are_deleted() {
        let mut shelf = Shelf::default();
        let friend = PlaylistCard {
            is_own: false,
            can_edit: false,
            ..card("theirs")
        };
        let entries = spotify();
        shelf.pin(&entries, &[], friend.clone(), None).expect("pin");
        shelf.pin(&entries, &[], card("a"), None).expect("pin");
        shelf
            .pin(&entries, &[], card("d"), Some(&uri("theirs")))
            .expect("pin");
        let names = |pins: Vec<PlaylistCard>| {
            let names: Vec<String> = pins.into_iter().map(|pin| pin.name).collect();
            names.join(" ")
        };
        assert_eq!(names(shelf.pinned(&entries, &[], true)), "d theirs a");
        shelf
            .pin(&entries, &[], card("a"), Some(&uri("d")))
            .expect("pin");
        assert_eq!(names(shelf.pinned(&entries, &[], true)), "a d theirs");
        // Where they stand in the library does not change.
        assert_eq!(text(&shelf.arrange(spotify())), "a WORK(b c) d");

        assert_eq!(
            names(shelf.pinned(&[playlist("a")], &[], false)),
            "a d theirs"
        );
        assert_eq!(names(shelf.pinned(&[playlist("a")], &[], true)), "a theirs");

        assert!(shelf.update_pin(&PlaylistCard {
            name: "New name".to_string(),
            ..friend
        }));
        assert!(shelf.unpin(&entries, &[], &uri("a")) && !shelf.unpin(&entries, &[], &uri("a")));
        assert_eq!(names(shelf.pinned(&entries, &[], true)), "d New name");
    }

    #[test]
    fn spotify_pins_are_shown_until_pins_are_changed_in_bside() {
        let mut shelf = Shelf::default();
        let entries = spotify();
        let sp_pins = vec![uri("d"), uri("b")];
        let names = |pins: Vec<PlaylistCard>| {
            pins.into_iter()
                .map(|pin| pin.name)
                .collect::<Vec<_>>()
                .join(" ")
        };
        assert_eq!(names(shelf.pinned(&entries, &sp_pins, true)), "d b");

        // Unpinning one takes over Spotify's pins and keeps the other.
        assert!(shelf.unpin(&entries, &sp_pins, &uri("d")));
        assert_eq!(names(shelf.pinned(&entries, &sp_pins, true)), "b");

        // Unpinning the last one keeps pins empty instead of reverting to Spotify's pins.
        assert!(shelf.unpin(&entries, &sp_pins, &uri("b")));
        assert_eq!(names(shelf.pinned(&entries, &sp_pins, true)), "");
    }
}
