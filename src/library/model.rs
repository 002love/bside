//! What the library shows. `web/src/types/library.ts` has the same shapes.

use serde::{Deserialize, Serialize};

pub use crate::spotify::NamedUri;

/// The address of the account's Liked Songs inside bside, whoever is signed in.
pub const LIKED_SONGS_URI: &str = "spotify:collection:tracks";

/// A station and its first songs, in playback order.
#[derive(Debug, Clone, Serialize)]
pub struct Radio {
    pub name: String,
    pub image_url: Option<String>,
    pub songs: Vec<Song>,
}

/// A song in a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Song {
    pub uri: String,
    pub name: String,
    pub artists: Vec<NamedUri>,
    pub album: Option<NamedUri>,
    pub cover_url: Option<String>,
    pub duration_ms: i64,
    pub explicit: bool,
    /// `false` if Spotify does not play it for this account.
    pub playable: bool,
    /// How often it was played on all of Spotify. Not for songs in playlists.
    pub spotify_plays: Option<i64>,
    /// Only for songs in a playlist or in Liked Songs.
    pub added_at_ms: Option<i64>,
    /// Only where several people add songs. The name is empty if it is not known.
    pub added_by: Option<NamedUri>,
    /// Tells two copies of a song in one playlist apart.
    pub row_id: Option<String>,
    /// In Liked Songs of the account.
    #[serde(default)]
    pub is_saved: bool,
    /// Friends who play it, the ones who play it most first.
    #[serde(default)]
    pub listeners: Vec<String>,
    /// Only in a blend: who of its people it is there for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blended_for: Vec<BlendedFor>,
    /// Beats per minute. Only for songs in a playlist or in Liked Songs, like the key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bpm: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<SongKey>,
}

/// The key a song is in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SongKey {
    /// `C♯m`.
    pub name: String,
    /// Its place on the Camelot wheel, `12A`. Songs from the same place or the one next to it
    /// sound well together.
    pub camelot: String,
    /// The color of that place, `#56f1da`.
    pub color: String,
}

/// Somebody whose taste a blend is made of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlendPerson {
    pub uri: String,
    pub name: String,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlendedFor {
    #[serde(flatten)]
    pub person: BlendPerson,
    pub because: BlendReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlendReason {
    PlaysSong,
    PlaysArtist,
    Added,
}

/// What is special about a blend. Its songs come like those of any playlist.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Blend {
    /// The account first.
    pub people: Vec<BlendPerson>,
    /// How much alike two people listen, in percent. Spotify has none for a group.
    pub taste_match: Option<u8>,
    /// What Spotify's phone app tells about it, one screen after the other.
    pub stories: Vec<BlendStory>,
}

/// In the language of the account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlendStory {
    pub title: String,
    pub subtitle: Option<String>,
    pub body: Option<String>,
    pub image_url: Option<String>,
    /// `#rrggbb`, like the colors of the text on it.
    pub background: String,
    pub title_color: String,
    pub text_color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtistCard {
    pub uri: String,
    pub name: String,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlbumKind {
    Album,
    Single,
    Ep,
    Compilation,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlbumCard {
    pub uri: String,
    pub name: String,
    pub kind: AlbumKind,
    /// Empty on the page of the artist it is by.
    pub artists: Vec<NamedUri>,
    pub cover_url: Option<String>,
    pub year: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaylistCard {
    pub uri: String,
    pub name: String,
    pub image_url: Option<String>,
    pub owner: Option<NamedUri>,
    pub total_songs: Option<i64>,
    /// Made by the signed-in account.
    pub is_own: bool,
    /// Own ones, and those of others that were shared for editing.
    pub can_edit: bool,
    pub added_at_ms: Option<i64>,
    /// Made by Spotify out of what a few people listen to.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_blend: bool,
}

/// One line of the library. The order is the one shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LibraryEntry {
    Playlist(PlaylistCard),
    Folder {
        id: String,
        name: String,
        entries: Vec<LibraryEntry>,
    },
}

impl LibraryEntry {
    /// Every playlist in `entries` and in the folders below them.
    pub fn playlists<'a>(entries: &'a [LibraryEntry], found: &mut Vec<&'a PlaylistCard>) {
        for entry in entries {
            match entry {
                Self::Playlist(playlist) => found.push(playlist),
                Self::Folder { entries, .. } => Self::playlists(entries, found),
            }
        }
    }
}

/// Playlists and folders of the account.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Library {
    pub entries: Vec<LibraryEntry>,
    pub liked_total: Option<i64>,
}

/// The albums and artists of the account.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    pub albums: Vec<AlbumCard>,
    pub artists: Vec<ArtistCard>,
}

/// Somebody who may add songs to a shared playlist.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Collaborator {
    pub uri: String,
    pub name: String,
    pub image_url: Option<String>,
    pub is_owner: bool,
}

/// How Spotify switches Mix on a playlist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MixMode {
    /// Editable playlist (`canMixPlaylist`): switches the playlist itself via `mix-state`.
    Playlist,
    /// Non-editable playlist (`MixabilityTrait`): switches a per-user auto-mix via
    /// `mix-auto-toggle-on` / `mix-auto-toggle-off`.
    Auto,
}

/// Everything about a playlist but its songs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaylistDetails {
    #[serde(flatten)]
    pub card: PlaylistCard,
    pub description: Option<String>,
    pub owner_image_url: Option<String>,
    /// `false` if only the owner and people they invited can open it.
    pub is_public: bool,
    /// Several people may change it.
    pub is_shared: bool,
    /// In the library of the account.
    pub is_saved: bool,
    pub followers: Option<i64>,
    /// People who may edit it, owner first. Empty if only the owner edits it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub collaborators: Vec<Collaborator>,
    /// Total number of people who may edit it, when several can.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collaborator_count: Option<i64>,
    /// Whether the songs flow into each other. Missing where the account cannot change that, and
    /// while nobody knows.
    #[serde(default)]
    pub is_mixed: Option<bool>,
    /// Whether and how the account can change Mix on this playlist.
    #[serde(skip)]
    pub mix_mode: Option<MixMode>,
}

/// A part of a long list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub offset: usize,
    pub total: usize,
}

impl<T> Default for Page<T> {
    fn default() -> Self {
        Self {
            items: Vec::new(),
            offset: 0,
            total: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlbumDetails {
    #[serde(flatten)]
    pub card: AlbumCard,
    /// `2001-03-12`, or as much of it as is known.
    pub release_date: Option<String>,
    pub label: Option<String>,
    pub copyright: Option<String>,
    pub artist_image_url: Option<String>,
    pub songs: Vec<Song>,
    pub total_songs: usize,
    /// In the library of the account.
    pub is_saved: bool,
    pub more_by_artist: Vec<AlbumCard>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtistDetails {
    #[serde(flatten)]
    pub card: ArtistCard,
    pub monthly_listeners: Option<i64>,
    /// The account follows them.
    pub is_saved: bool,
    pub popular: Vec<Song>,
    /// The first ones of each kind. `releases` has all of them.
    pub albums: Page<AlbumCard>,
    pub singles: Page<AlbumCard>,
    pub compilations: Page<AlbumCard>,
    pub related: Vec<ArtistCard>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReleaseGroup {
    Albums,
    Singles,
    Compilations,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SearchHit {
    Song(Box<Song>),
    Artist(ArtistCard),
    Album(AlbumCard),
    Playlist(PlaylistCard),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchResults {
    /// What Spotify takes for the best match.
    pub top: Option<SearchHit>,
    pub songs: Page<Song>,
    pub artists: Page<ArtistCard>,
    pub albums: Page<AlbumCard>,
    pub playlists: Page<PlaylistCard>,
    #[serde(default)]
    pub podcasts: Podcasts,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchKind {
    #[default]
    All,
    Songs,
    Artists,
    Albums,
    Playlists,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PodcastList {
    Shows,
    Episodes,
    Show(String),
    Search(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Show {
    pub uri: String,
    pub name: String,
    pub publisher: String,
    pub description: String,
    pub image_url: Option<String>,
    pub is_saved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Episode {
    pub uri: String,
    pub name: String,
    pub show: Option<NamedUri>,
    pub description: String,
    pub image_url: Option<String>,
    pub release_date: String,
    pub duration_ms: i64,
    pub resume_ms: i64,
    pub played: bool,
    pub playable: bool,
    pub is_saved: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Podcasts {
    pub shows: Vec<Show>,
    pub episodes: Vec<Episode>,
    pub next_offset: Option<usize>,
}
