//! Catalog, cast and playlists for `bside demo`.
//!
//! The music is real: artists, albums, tracklists, durations, release dates, labels and cover
//! URLs come from `catalog.json`, built from Apple's public iTunes Search API by
//! `scripts/media/catalog.mjs`. Spotify IDs are random base62 drawn from the seed, so nothing
//! resolves to real Spotify objects. The people, their playlists and their listening are
//! invented.

use std::collections::HashMap;

use chrono::{Duration, NaiveDate};
use serde::Deserialize;

use super::rng::Rng;

/// Number of days of history in the generated archive.
pub const HISTORY_DAYS: i64 = 90;

/// Real-music catalog, embedded at compile time.
const CATALOG_JSON: &str = include_str!("catalog.json");

/// Fallback art style per scene (used only when a cover can't be downloaded).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtStyle {
    Aura,
    Stripes,
    Blocks,
    Chrome,
    Landscape,
    Rings,
    Window,
    Sunset,
}

/// A listening scene: a cluster of related artists that personas weight.
pub struct GenreDef {
    pub key: &'static str,
    pub style: ArtStyle,
    pub hues: &'static [f64],
}

pub const INDIE_ROCK: usize = 0;
pub const BEDROOM: usize = 1;
pub const HIP_HOP: usize = 2;
pub const RNB: usize = 3;
pub const POP: usize = 4;
pub const ELECTRONIC: usize = 5;
pub const ALT_ROCK: usize = 6;
pub const THROWBACKS: usize = 7;

/// Scene order must match `SCENES` in `scripts/media/catalog.mjs`.
pub const GENRES: [GenreDef; 8] = [
    GenreDef {
        key: "indie_rock",
        style: ArtStyle::Stripes,
        hues: &[204.0, 96.0, 48.0, 266.0, 168.0],
    },
    GenreDef {
        key: "bedroom",
        style: ArtStyle::Aura,
        hues: &[318.0, 276.0, 12.0, 196.0, 340.0],
    },
    GenreDef {
        key: "hip_hop",
        style: ArtStyle::Chrome,
        hues: &[322.0, 188.0, 280.0, 52.0, 152.0],
    },
    GenreDef {
        key: "rnb",
        style: ArtStyle::Window,
        hues: &[262.0, 176.0, 22.0, 212.0, 330.0],
    },
    GenreDef {
        key: "pop",
        style: ArtStyle::Sunset,
        hues: &[16.0, 330.0, 286.0, 190.0, 40.0],
    },
    GenreDef {
        key: "electronic",
        style: ArtStyle::Rings,
        hues: &[86.0, 0.0, 190.0, 300.0, 24.0],
    },
    GenreDef {
        key: "alt_rock",
        style: ArtStyle::Landscape,
        hues: &[32.0, 140.0, 18.0, 48.0, 168.0],
    },
    GenreDef {
        key: "throwbacks",
        style: ArtStyle::Blocks,
        hues: &[212.0, 36.0, 8.0, 186.0, 46.0],
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Chronotype {
    /// After-work listener with a strong 18:00–23:00 peak.
    Evening,
    /// Lives after dark: 22:00–03:00.
    NightOwl,
    /// Weekday 07:00–09:00 and 17:00–19:00 commutes.
    Commuter,
    /// Barely listens on weekdays, marathons on weekends.
    WeekendBinger,
    /// Background music during office hours.
    WorkHours,
}

impl Chronotype {
    /// Relative session-start weights per local hour.
    pub fn hourly_weights(self, weekend: bool) -> [f64; 24] {
        match (self, weekend) {
            (Chronotype::Evening, false) => [
                0.35, 0.12, 0.04, 0.02, 0.02, 0.03, 0.15, 0.6, 0.9, 0.6, 0.45, 0.45, 0.8, 0.6,
                0.45, 0.45, 0.6, 1.1, 1.7, 2.1, 2.5, 2.7, 2.2, 1.2,
            ],
            (Chronotype::Evening, true) => [
                0.6, 0.35, 0.12, 0.04, 0.02, 0.02, 0.03, 0.1, 0.3, 0.7, 1.1, 1.4, 1.5, 1.4, 1.3,
                1.3, 1.4, 1.6, 1.9, 2.2, 2.4, 2.4, 2.0, 1.3,
            ],
            (Chronotype::NightOwl, false) => [
                2.2, 1.8, 1.2, 0.5, 0.12, 0.03, 0.02, 0.05, 0.2, 0.3, 0.35, 0.4, 0.5, 0.5, 0.45,
                0.5, 0.6, 0.8, 1.1, 1.4, 1.8, 2.3, 2.8, 2.7,
            ],
            (Chronotype::NightOwl, true) => [
                2.8, 2.6, 2.0, 1.2, 0.4, 0.08, 0.02, 0.02, 0.05, 0.1, 0.3, 0.6, 0.8, 0.9, 0.9, 0.9,
                1.0, 1.1, 1.3, 1.6, 2.0, 2.5, 3.0, 3.0,
            ],
            (Chronotype::Commuter, false) => [
                0.05, 0.02, 0.01, 0.01, 0.02, 0.1, 0.9, 3.2, 3.4, 1.0, 0.3, 0.3, 0.7, 0.4, 0.3,
                0.4, 1.0, 2.8, 3.0, 1.2, 0.8, 0.7, 0.5, 0.2,
            ],
            (Chronotype::Commuter, true) => [
                0.2, 0.08, 0.02, 0.01, 0.01, 0.02, 0.05, 0.2, 0.5, 0.9, 1.2, 1.4, 1.3, 1.2, 1.2,
                1.3, 1.4, 1.5, 1.4, 1.2, 1.1, 1.0, 0.8, 0.5,
            ],
            (Chronotype::WeekendBinger, false) => [
                0.2, 0.05, 0.02, 0.01, 0.01, 0.02, 0.05, 0.2, 0.3, 0.2, 0.15, 0.2, 0.4, 0.3, 0.2,
                0.25, 0.4, 0.7, 1.0, 1.3, 1.5, 1.6, 1.3, 0.7,
            ],
            (Chronotype::WeekendBinger, true) => [
                1.6, 1.1, 0.6, 0.2, 0.05, 0.02, 0.02, 0.05, 0.15, 0.4, 1.0, 1.6, 2.0, 2.2, 2.3,
                2.4, 2.4, 2.4, 2.4, 2.5, 2.6, 2.6, 2.4, 2.0,
            ],
            (Chronotype::WorkHours, false) => [
                0.05, 0.02, 0.01, 0.01, 0.01, 0.02, 0.1, 0.4, 1.4, 2.8, 2.6, 2.0, 0.8, 2.2, 2.6,
                2.4, 1.8, 0.8, 0.4, 0.4, 0.5, 0.5, 0.3, 0.12,
            ],
            (Chronotype::WorkHours, true) => [
                0.1, 0.04, 0.01, 0.01, 0.01, 0.01, 0.02, 0.1, 0.3, 0.6, 0.9, 0.9, 0.8, 0.7, 0.7,
                0.7, 0.6, 0.6, 0.6, 0.6, 0.6, 0.5, 0.35, 0.2,
            ],
        }
    }

    /// Multiplier on daily listening volume for weekdays vs weekends.
    pub fn day_factor(self, weekend: bool) -> f64 {
        match (self, weekend) {
            (Chronotype::Evening, false) => 1.0,
            (Chronotype::Evening, true) => 1.2,
            (Chronotype::NightOwl, false) => 0.95,
            (Chronotype::NightOwl, true) => 1.35,
            (Chronotype::Commuter, false) => 1.15,
            (Chronotype::Commuter, true) => 0.75,
            (Chronotype::WeekendBinger, false) => 0.35,
            (Chronotype::WeekendBinger, true) => 2.6,
            (Chronotype::WorkHours, false) => 1.3,
            (Chronotype::WorkHours, true) => 0.35,
        }
    }

    /// Typical number of tracks per listening session.
    pub fn session_tracks(self, weekend: bool) -> f64 {
        match (self, weekend) {
            (Chronotype::Evening, _) => 11.0,
            (Chronotype::NightOwl, _) => 13.0,
            (Chronotype::Commuter, false) => 9.0,
            (Chronotype::Commuter, true) => 11.0,
            (Chronotype::WeekendBinger, false) => 7.0,
            (Chronotype::WeekendBinger, true) => 22.0,
            (Chronotype::WorkHours, false) => 20.0,
            (Chronotype::WorkHours, true) => 9.0,
        }
    }
}

/// Context-choice weights for a listening segment.
#[derive(Debug, Clone, Copy)]
pub struct ContextMix {
    pub album: f64,
    pub own_playlist: f64,
    pub liked: f64,
    pub friend_playlist: f64,
    pub dj: f64,
    pub artist: f64,
}

pub struct PersonaDef {
    pub name: &'static str,
    /// Earlier display name, if the friend renamed their profile during the archive window.
    pub previous_name: Option<&'static str>,
    pub chronotype: Chronotype,
    /// Weights in `GENRES` order.
    pub genre_weights: [f64; 8],
    pub favorite_artists: &'static [&'static str],
    pub plays_per_day: f64,
    pub skip_rate: f64,
    pub loop_rate: f64,
    pub trendsetter: bool,
    pub listens_to_podcasts: bool,
    pub mix: ContextMix,
    pub avatar_hues: (f64, f64),
    /// Profile picture: `assets/avatars/NN.jpg`.
    pub avatar: u8,
}

/// The account owner ("you") is always index 0.
pub const OWNER: usize = 0;

pub const PERSONAS: [PersonaDef; 10] = [
    PersonaDef {
        name: "robin",
        previous_name: None,
        chronotype: Chronotype::Evening,
        genre_weights: [0.26, 0.3, 0.02, 0.06, 0.04, 0.02, 0.2, 0.1],
        favorite_artists: &["Arctic Monkeys", "Mitski", "Radiohead", "Mac DeMarco"],
        plays_per_day: 34.0,
        skip_rate: 0.14,
        loop_rate: 0.03,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.26,
            own_playlist: 0.3,
            liked: 0.24,
            friend_playlist: 0.15,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (28.0, 58.0),
        avatar: 1,
    },
    PersonaDef {
        name: "maya",
        previous_name: None,
        chronotype: Chronotype::NightOwl,
        genre_weights: [0.04, 0.16, 0.06, 0.26, 0.4, 0.06, 0.0, 0.02],
        favorite_artists: &["Charli xcx", "SZA", "Chappell Roan", "Frank Ocean"],
        plays_per_day: 40.0,
        skip_rate: 0.22,
        loop_rate: 0.05,
        trendsetter: true,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.24,
            own_playlist: 0.3,
            liked: 0.28,
            friend_playlist: 0.05,
            dj: 0.08,
            artist: 0.05,
        },
        avatar_hues: (282.0, 318.0),
        avatar: 4,
    },
    PersonaDef {
        name: "Theo",
        previous_name: None,
        chronotype: Chronotype::Commuter,
        genre_weights: [0.06, 0.0, 0.32, 0.06, 0.0, 0.52, 0.0, 0.04],
        favorite_artists: &["Fred again..", "Daft Punk", "Kendrick Lamar"],
        plays_per_day: 24.0,
        skip_rate: 0.12,
        loop_rate: 0.02,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.22,
            own_playlist: 0.43,
            liked: 0.15,
            friend_playlist: 0.15,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (115.0, 150.0),
        avatar: 11,
    },
    PersonaDef {
        name: "kiki",
        previous_name: None,
        chronotype: Chronotype::Evening,
        genre_weights: [0.2, 0.38, 0.0, 0.08, 0.06, 0.0, 0.12, 0.16],
        favorite_artists: &["Mitski", "Clairo", "Arctic Monkeys", "Fleetwood Mac"],
        plays_per_day: 27.0,
        skip_rate: 0.1,
        loop_rate: 0.03,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.32,
            own_playlist: 0.3,
            liked: 0.18,
            friend_playlist: 0.15,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (345.0, 20.0),
        avatar: 5,
    },
    PersonaDef {
        name: "frogboy",
        previous_name: None,
        chronotype: Chronotype::WeekendBinger,
        genre_weights: [0.0, 0.0, 0.62, 0.08, 0.06, 0.2, 0.04, 0.0],
        favorite_artists: &["Playboi Carti", "Travis Scott", "Tyler, The Creator"],
        plays_per_day: 30.0,
        skip_rate: 0.26,
        loop_rate: 0.12,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.15,
            own_playlist: 0.32,
            liked: 0.2,
            friend_playlist: 0.1,
            dj: 0.18,
            artist: 0.05,
        },
        avatar_hues: (160.0, 195.0),
        avatar: 12,
    },
    PersonaDef {
        name: "ren.",
        previous_name: None,
        chronotype: Chronotype::WorkHours,
        genre_weights: [0.06, 0.04, 0.02, 0.16, 0.0, 0.46, 0.12, 0.14],
        favorite_artists: &["Jamie xx", "KAYTRANADA", "Beach House"],
        plays_per_day: 38.0,
        skip_rate: 0.07,
        loop_rate: 0.01,
        trendsetter: false,
        listens_to_podcasts: true,
        mix: ContextMix {
            album: 0.12,
            own_playlist: 0.56,
            liked: 0.1,
            friend_playlist: 0.17,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (252.0, 285.0),
        avatar: 13,
    },
    PersonaDef {
        name: "lou",
        previous_name: None,
        chronotype: Chronotype::Evening,
        genre_weights: [0.0, 0.0, 0.24, 0.3, 0.0, 0.04, 0.0, 0.42],
        favorite_artists: &[
            "Stevie Wonder",
            "Mariya Takeuchi",
            "Frank Ocean",
            "Kendrick Lamar",
        ],
        plays_per_day: 21.0,
        skip_rate: 0.09,
        loop_rate: 0.02,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.42,
            own_playlist: 0.28,
            liked: 0.15,
            friend_playlist: 0.1,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (226.0, 262.0),
        avatar: 9,
    },
    PersonaDef {
        name: "mira ♡",
        previous_name: None,
        chronotype: Chronotype::Evening,
        genre_weights: [0.04, 0.3, 0.0, 0.2, 0.44, 0.0, 0.0, 0.02],
        favorite_artists: &[
            "Sabrina Carpenter",
            "Olivia Rodrigo",
            "Lana Del Rey",
            "Daniel Caesar",
        ],
        plays_per_day: 25.0,
        skip_rate: 0.15,
        loop_rate: 0.04,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.26,
            own_playlist: 0.3,
            liked: 0.3,
            friend_playlist: 0.09,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (310.0, 345.0),
        avatar: 16,
    },
    PersonaDef {
        name: "jules ☾",
        previous_name: None,
        chronotype: Chronotype::NightOwl,
        genre_weights: [0.04, 0.06, 0.0, 0.0, 0.0, 0.24, 0.66, 0.0],
        favorite_artists: &["Deftones", "Radiohead", "Slowdive"],
        plays_per_day: 20.0,
        skip_rate: 0.11,
        loop_rate: 0.04,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.3,
            own_playlist: 0.4,
            liked: 0.1,
            friend_playlist: 0.15,
            dj: 0.0,
            artist: 0.05,
        },
        avatar_hues: (196.0, 232.0),
        avatar: 15,
    },
    PersonaDef {
        name: "noor",
        previous_name: Some("noor ✿"),
        chronotype: Chronotype::Evening,
        genre_weights: [0.24, 0.36, 0.0, 0.0, 0.06, 0.0, 0.34, 0.0],
        favorite_artists: &[
            "Phoebe Bridgers",
            "Cigarettes After Sex",
            "beabadoobee",
            "Slowdive",
        ],
        plays_per_day: 22.0,
        skip_rate: 0.12,
        loop_rate: 0.03,
        trendsetter: false,
        listens_to_podcasts: false,
        mix: ContextMix {
            album: 0.3,
            own_playlist: 0.3,
            liked: 0.25,
            friend_playlist: 0.15,
            dj: 0.0,
            artist: 0.0,
        },
        avatar_hues: (85.0, 120.0),
        avatar: 14,
    },
];

/// Playlists that only fill the owner's library: nobody listens from them, so that the history of
/// a seed stays the same.
const LIBRARY_PLAYLISTS: &[(&str, &[usize], usize)] = &[
    ("before we go out", &[POP, ELECTRONIC], 31),
    ("last song before home", &[RNB, INDIE_ROCK], 18),
    ("everyone knows this one", &[POP, THROWBACKS], 44),
    ("birthday, add your songs", &[POP, HIP_HOP, ELECTRONIC], 57),
    ("no words", &[ELECTRONIC, BEDROOM], 46),
    ("emails", &[INDIE_ROCK, THROWBACKS], 25),
    ("deadline", &[ELECTRONIC, ALT_ROCK], 19),
    ("sunday kitchen", &[RNB, THROWBACKS], 26),
];

/// The library of the owner, in this order. A name with playlists is a folder.
pub enum Shelf {
    Playlist(&'static str),
    Folder(&'static str, &'static [&'static str]),
}

pub const LIBRARY: &[Shelf] = &[
    Shelf::Folder("late night", &["3am drive", "walk home"]),
    Shelf::Folder(
        "party",
        &[
            "before we go out",
            "everyone knows this one",
            "birthday, add your songs",
            "last song before home",
        ],
    ),
    Shelf::Folder("work", &["no words", "emails", "deadline"]),
    Shelf::Playlist("golden hour"),
    Shelf::Playlist("guilty pleasures"),
    Shelf::Playlist("sunday kitchen"),
    Shelf::Playlist("brat summer forever"),
    Shelf::Playlist("vinyl sundays"),
    Shelf::Playlist("shoegaze for sunsets"),
];

/// Where friends add songs too.
pub const SHARED_PLAYLIST: &str = "birthday, add your songs";

pub struct PlaylistDef {
    pub owner: usize,
    pub name: &'static str,
    pub public: bool,
    pub genres: &'static [usize],
    pub size: usize,
    pub followers: i64,
    /// Custom art (true) or an auto-generated 2x2 mosaic of album covers (false).
    pub custom_art: bool,
    /// Window day the playlist was published (generates a `playlist_added` event).
    pub added_day: Option<i64>,
    /// Window day the playlist was made private/deleted (generates `playlist_removed`).
    pub removed_day: Option<i64>,
}

pub const PLAYLISTS: &[PlaylistDef] = &[
    PlaylistDef {
        owner: 0,
        name: "walk home",
        public: true,
        genres: &[BEDROOM, INDIE_ROCK, ALT_ROCK],
        size: 34,
        followers: 41,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 0,
        name: "golden hour",
        public: true,
        genres: &[BEDROOM, INDIE_ROCK, THROWBACKS],
        size: 28,
        followers: 17,
        custom_art: false,
        added_day: Some(52),
        removed_day: None,
    },
    PlaylistDef {
        owner: 0,
        name: "3am drive",
        public: false,
        genres: &[ALT_ROCK, RNB, BEDROOM, ELECTRONIC],
        size: 32,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 0,
        name: "guilty pleasures",
        public: false,
        genres: &[POP, THROWBACKS],
        size: 22,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 1,
        name: "brat summer forever",
        public: true,
        genres: &[POP, ELECTRONIC],
        size: 40,
        followers: 126,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 1,
        name: "main character energy",
        public: true,
        genres: &[POP, RNB],
        size: 32,
        followers: 58,
        custom_art: false,
        added_day: Some(61),
        removed_day: None,
    },
    PlaylistDef {
        owner: 1,
        name: "do not disturb",
        public: false,
        genres: &[RNB, BEDROOM, POP],
        size: 46,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 2,
        name: "commute",
        public: true,
        genres: &[ELECTRONIC, HIP_HOP],
        size: 36,
        followers: 23,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 2,
        name: "old commute",
        public: true,
        genres: &[ELECTRONIC],
        size: 18,
        followers: 4,
        custom_art: false,
        added_day: None,
        removed_day: Some(34),
    },
    PlaylistDef {
        owner: 2,
        name: "warehouse",
        public: false,
        genres: &[ELECTRONIC, HIP_HOP],
        size: 30,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 3,
        name: "kitchen dancing",
        public: true,
        genres: &[THROWBACKS, RNB, POP],
        size: 30,
        followers: 64,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 3,
        name: "sad girl autumn",
        public: true,
        genres: &[BEDROOM, ALT_ROCK],
        size: 35,
        followers: 29,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 3,
        name: "letters i never sent",
        public: false,
        genres: &[BEDROOM, INDIE_ROCK],
        size: 26,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 4,
        name: "RAGE",
        public: true,
        genres: &[HIP_HOP],
        size: 38,
        followers: 211,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 4,
        name: "gym rat era",
        public: true,
        genres: &[HIP_HOP, ELECTRONIC],
        size: 24,
        followers: 9,
        custom_art: false,
        added_day: Some(74),
        removed_day: None,
    },
    PlaylistDef {
        owner: 4,
        name: "on repeat (embarrassing)",
        public: false,
        genres: &[POP, HIP_HOP],
        size: 18,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 5,
        name: "deep work",
        public: true,
        genres: &[ELECTRONIC, ALT_ROCK],
        size: 45,
        followers: 302,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 5,
        name: "focus mode",
        public: false,
        genres: &[ELECTRONIC, THROWBACKS, RNB],
        size: 40,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 6,
        name: "vinyl sundays",
        public: true,
        genres: &[THROWBACKS],
        size: 33,
        followers: 47,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 6,
        name: "city pop & chill",
        public: true,
        genres: &[THROWBACKS, RNB],
        size: 28,
        followers: 88,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 7,
        name: "pink pony club",
        public: true,
        genres: &[POP],
        size: 34,
        followers: 39,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 7,
        name: "slow dancing in the kitchen",
        public: false,
        genres: &[RNB, BEDROOM, POP],
        size: 24,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 8,
        name: "4am",
        public: true,
        genres: &[ALT_ROCK, ELECTRONIC],
        size: 31,
        followers: 19,
        custom_art: true,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 8,
        name: "untitled 04",
        public: false,
        genres: &[ALT_ROCK],
        size: 20,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 9,
        name: "shoegaze for sunsets",
        public: true,
        genres: &[ALT_ROCK, BEDROOM],
        size: 30,
        followers: 22,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
    PlaylistDef {
        owner: 9,
        name: "summer reset",
        public: true,
        genres: &[INDIE_ROCK, POP],
        size: 16,
        followers: 3,
        custom_art: false,
        added_day: None,
        removed_day: Some(47),
    },
    PlaylistDef {
        owner: 9,
        name: "quiet things",
        public: false,
        genres: &[BEDROOM, ALT_ROCK],
        size: 28,
        followers: 0,
        custom_art: false,
        added_day: None,
        removed_day: None,
    },
];

/// Fictional people outside the tracked circle (followers / follows only), named the way
/// people actually name Spotify profiles.
const EXTRA_NAMES: &[&str] = &[
    "elio",
    "hana ✿",
    "felix",
    "yara",
    "oskar",
    "matteo",
    "clara",
    "anouk",
    "kai",
    "dev",
    "tomás",
    "bruno",
    "leila",
    "ingrid",
    "emeka",
    "zofia",
    "kestrel.fm",
    "lowlight_jo",
    "nina k.",
    "softwavebrain",
    "tape.deck.tom",
    "mxrcel",
    "ploverr",
    "juno on vinyl",
    "the_late_shift",
    "auroravisuals",
    "sam",
    "ines",
    "noah",
    "lucie",
    "marco",
    "aiko",
    "benji",
    "rosa",
];

/// Spare profile pictures for people outside the circle (`assets/avatars/NN.jpg`).
const EXTRA_AVATARS: &[u8] = &[2, 3, 6, 7, 8, 10, 17];

#[derive(Debug, Clone)]
pub struct Artist {
    pub id: String,
    pub uri: String,
    pub name: String,
    /// Scene index into `GENRES`.
    pub genre: usize,
    pub popularity: i32,
    /// Spotify-style genre tags (empty for featured guests).
    pub genres: Vec<String>,
    /// Featured-only artist with no albums of its own in the catalog.
    pub guest: bool,
    /// Remote artist photo, if known.
    pub picture: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Album {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub artist: usize,
    pub album_type: &'static str,
    pub release_date: NaiveDate,
    pub label: String,
    pub tracks: Vec<usize>,
    pub art_key: String,
    /// Remote cover image (640x640).
    pub cover: String,
    /// Window day around which the album "breaks" in the friend circle.
    pub buzz_day: i64,
    pub is_new_release: bool,
}

#[derive(Debug, Clone)]
pub struct Track {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub artist: usize,
    pub featured: Vec<usize>,
    pub album: usize,
    pub disc_number: i32,
    pub track_number: i32,
    pub duration_ms: i64,
    pub popularity: i32,
    pub explicit: bool,
    pub isrc: String,
    /// One of the songs everyone knows from this album.
    pub hit: bool,
}

#[derive(Debug, Clone)]
pub struct Episode {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub duration_ms: i64,
    pub release_date: NaiveDate,
}

#[derive(Debug, Clone)]
pub struct Show {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub publisher: String,
    pub art_key: String,
    pub cover: String,
    pub episodes: Vec<Episode>,
}

#[derive(Debug, Clone)]
pub struct Playlist {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub owner: usize,
    pub public: bool,
    pub followers: i64,
    pub tracks: Vec<usize>,
    pub art_key: String,
    pub custom_art: bool,
    pub added_day: Option<i64>,
    pub removed_day: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct Person {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub persona: usize,
    pub avatar_key: String,
    pub color: i64,
    pub liked: Vec<usize>,
    pub favorites: Vec<usize>,
    /// Listening affinity per track (0 = never plays it).
    pub affinity: Vec<f64>,
    /// Window day each album becomes part of this person's rotation.
    pub discovery_day: Vec<i64>,
    pub playlists: Vec<usize>,
    /// Friends' public playlists this person keeps coming back to.
    pub followed_playlists: Vec<usize>,
}

impl Person {
    pub fn def(&self) -> &'static PersonaDef {
        &PERSONAS[self.persona]
    }
}

#[derive(Debug, Clone)]
pub struct ExtraUser {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub avatar_key: Option<String>,
    /// Profile picture (`assets/avatars/NN.jpg`), if the person set one.
    pub avatar: Option<u8>,
}

pub struct Catalog {
    pub seed: u64,
    /// Local calendar date of window day 0.
    pub start_date: NaiveDate,
    pub artists: Vec<Artist>,
    pub albums: Vec<Album>,
    pub tracks: Vec<Track>,
    pub shows: Vec<Show>,
    pub playlists: Vec<Playlist>,
    pub people: Vec<Person>,
    pub extras: Vec<ExtraUser>,
}

#[derive(Deserialize)]
struct CatalogFile {
    scenes: Vec<String>,
    artists: Vec<ArtistFile>,
    shows: Vec<ShowFile>,
}

#[derive(Deserialize)]
struct ArtistFile {
    name: String,
    scene: String,
    popularity: i32,
    genres: Vec<String>,
    picture: Option<String>,
    albums: Vec<AlbumFile>,
}

#[derive(Deserialize)]
struct AlbumFile {
    title: String,
    album_type: String,
    release_date: String,
    label: Option<String>,
    cover: String,
    tracks: Vec<TrackFile>,
}

#[derive(Deserialize)]
struct TrackFile {
    name: String,
    disc: i32,
    number: i32,
    duration_ms: i64,
    explicit: bool,
    hit: bool,
    #[serde(default)]
    featured: Vec<String>,
}

#[derive(Deserialize)]
struct ShowFile {
    name: String,
    publisher: String,
    cover: String,
    episodes: Vec<EpisodeFile>,
}

#[derive(Deserialize)]
struct EpisodeFile {
    name: String,
    duration_ms: i64,
}

fn load_catalog_file() -> CatalogFile {
    let file: CatalogFile =
        serde_json::from_str(CATALOG_JSON).expect("src/demo/catalog.json is valid");
    let keys: Vec<&str> = GENRES.iter().map(|g| g.key).collect();
    assert_eq!(file.scenes, keys, "catalog.json scenes must match GENRES");
    file
}

fn album_type(raw: &str) -> &'static str {
    match raw {
        "single" => "single",
        "compilation" => "compilation",
        _ => "album",
    }
}

impl Catalog {
    /// Builds the catalog, cast and playlists for `seed`, with the archive window ending on `today`.
    pub fn generate(seed: u64, today: NaiveDate) -> Self {
        let start_date = today - Duration::days(HISTORY_DAYS - 1);
        let mut id_rng = Rng::derive(seed, "ids");
        let mut rng = Rng::derive(seed, "catalog");
        let file = load_catalog_file();

        let mut artists: Vec<Artist> = Vec::new();
        let mut artist_index: HashMap<String, usize> = HashMap::new();
        for a in &file.artists {
            let genre = GENRES
                .iter()
                .position(|g| g.key == a.scene)
                .expect("known scene");
            let id = id_rng.base62_id(22);
            artist_index.insert(a.name.to_lowercase(), artists.len());
            artists.push(Artist {
                uri: format!("spotify:artist:{id}"),
                id,
                name: a.name.clone(),
                genre,
                popularity: a.popularity,
                genres: a.genres.clone(),
                guest: false,
                picture: a.picture.clone(),
            });
        }

        let mut albums: Vec<Album> = Vec::new();
        let mut tracks: Vec<Track> = Vec::new();
        for (a_idx, a) in file.artists.iter().enumerate() {
            let artist_pop = artists[a_idx].popularity;
            for al in &a.albums {
                let release_date = NaiveDate::parse_from_str(&al.release_date, "%Y-%m-%d")
                    .expect("catalog release_date is YYYY-MM-DD");
                let is_new_release = release_date >= start_date;
                let buzz_day = if is_new_release {
                    (release_date - start_date).num_days()
                } else if rng.chance(0.55) {
                    rng.range(-60, 6)
                } else {
                    rng.range(6, HISTORY_DAYS - 6)
                };
                let album_id = id_rng.base62_id(22);
                let album_index = albums.len();
                let mut album = Album {
                    uri: format!("spotify:album:{album_id}"),
                    art_key: format!("album/{album_id}"),
                    id: album_id,
                    name: al.title.clone(),
                    artist: a_idx,
                    album_type: album_type(&al.album_type),
                    release_date,
                    label: al.label.clone().unwrap_or_else(|| a.name.clone()),
                    tracks: Vec::new(),
                    cover: al.cover.clone(),
                    buzz_day,
                    is_new_release,
                };
                for t in &al.tracks {
                    let featured = t
                        .featured
                        .iter()
                        .map(|name| {
                            let key = name.to_lowercase();
                            if let Some(&idx) = artist_index.get(&key) {
                                return idx;
                            }
                            let id = id_rng.base62_id(22);
                            artist_index.insert(key, artists.len());
                            artists.push(Artist {
                                uri: format!("spotify:artist:{id}"),
                                id,
                                name: name.clone(),
                                genre: artists[a_idx].genre,
                                popularity: (artist_pop - 15).max(20),
                                genres: Vec::new(),
                                guest: true,
                                picture: None,
                            });
                            artists.len() - 1
                        })
                        .filter(|idx| *idx != a_idx)
                        .collect();
                    let popularity = if t.hit {
                        artist_pop + rng.range(-4, 5) as i32
                    } else {
                        artist_pop - 16 + rng.range(-8, 7) as i32 - t.number / 3
                    }
                    .clamp(5, 96);
                    let track_id = id_rng.base62_id(22);
                    let isrc = format!(
                        "QZ{}{:02}{:05}",
                        id_rng.base62_id(3).to_uppercase(),
                        release_date.format("%y"),
                        rng.range(10_000, 99_999)
                    );
                    album.tracks.push(tracks.len());
                    tracks.push(Track {
                        uri: format!("spotify:track:{track_id}"),
                        id: track_id,
                        name: t.name.clone(),
                        artist: a_idx,
                        featured,
                        album: album_index,
                        disc_number: t.disc,
                        track_number: t.number,
                        duration_ms: t.duration_ms,
                        popularity,
                        explicit: t.explicit,
                        isrc,
                        hit: t.hit,
                    });
                }
                albums.push(album);
            }
        }

        let shows = build_shows(&file.shows, &mut id_rng, start_date);
        let extras = build_extras(&mut id_rng, &mut rng);

        let mut people: Vec<Person> = PERSONAS
            .iter()
            .enumerate()
            .map(|(p_idx, def)| {
                let id = id_rng.user_id();
                let mut prng = Rng::derive(seed, &format!("taste:{}", def.name));
                let affinity = build_affinity(def, &artists, &tracks, &mut prng);
                let discovery_day = build_discovery(def, &albums, &mut prng);
                let mut favorites = weighted_sample(&affinity, 12, &mut prng);
                favorites.sort_unstable();
                let mut affinity = affinity;
                for &f in &favorites {
                    affinity[f] *= 3.0;
                }
                let liked_count = prng.range(80, 140) as usize;
                let mut liked = weighted_sample(&affinity, liked_count, &mut prng);
                liked.sort_unstable();
                let (h1, _) = def.avatar_hues;
                let (r, g, b) = hsl_to_rgb(h1, 0.62, 0.42);
                Person {
                    uri: format!("spotify:user:{id}"),
                    avatar_key: format!("avatar/{id}"),
                    id,
                    name: def.name.to_string(),
                    persona: p_idx,
                    color: ((r as i64) << 16) | ((g as i64) << 8) | b as i64,
                    liked,
                    favorites,
                    affinity,
                    discovery_day,
                    playlists: Vec::new(),
                    followed_playlists: Vec::new(),
                }
            })
            .collect();

        let mut playlists = Vec::new();
        for def in PLAYLISTS {
            let owner = &people[def.owner];
            let mut prng = Rng::derive(seed, &format!("playlist:{}", def.name));
            let weights: Vec<f64> = tracks
                .iter()
                .enumerate()
                .map(|(t_idx, t)| {
                    let genre = artists[t.artist].genre;
                    if def.genres.contains(&genre) {
                        0.2 + owner.affinity[t_idx]
                    } else {
                        0.0
                    }
                })
                .collect();
            let chosen = weighted_sample(&weights, def.size, &mut prng);
            let id = id_rng.base62_id(22);
            people[def.owner].playlists.push(playlists.len());
            playlists.push(Playlist {
                uri: format!("spotify:playlist:{id}"),
                art_key: format!("playlist/{id}"),
                id,
                name: def.name.to_string(),
                owner: def.owner,
                public: def.public,
                followers: def.followers,
                tracks: chosen,
                custom_art: def.custom_art,
                added_day: def.added_day,
                removed_day: def.removed_day,
            });
        }

        for (p_idx, person) in people.iter_mut().enumerate() {
            let mut prng = Rng::derive(seed, &format!("follows:{}", person.name));
            let weights: Vec<f64> = playlists
                .iter()
                .map(|pl| {
                    if pl.owner == p_idx || !pl.public {
                        return 0.0;
                    }
                    let score: f64 = pl.tracks.iter().map(|t| person.affinity[*t]).sum();
                    (score / pl.tracks.len().max(1) as f64).powf(1.5) * prng.range_f64(0.5, 1.5)
                })
                .collect();
            let n = prng.range(2, 4) as usize;
            person.followed_playlists = weighted_sample(&weights, n, &mut prng);
        }

        let mut library_ids = Rng::derive(seed, "library ids");
        for (name, genres, size) in LIBRARY_PLAYLISTS {
            let mut prng = Rng::derive(seed, &format!("playlist:{name}"));
            let weights: Vec<f64> = tracks
                .iter()
                .enumerate()
                .map(|(index, track)| {
                    if genres.contains(&artists[track.artist].genre) {
                        0.2 + people[OWNER].affinity[index]
                    } else {
                        0.0
                    }
                })
                .collect();
            let id = library_ids.base62_id(22);
            playlists.push(Playlist {
                uri: format!("spotify:playlist:{id}"),
                art_key: format!("playlist/{id}"),
                id,
                name: name.to_string(),
                owner: OWNER,
                public: false,
                followers: 0,
                tracks: weighted_sample(&weights, *size, &mut prng),
                custom_art: false,
                added_day: None,
                removed_day: None,
            });
        }

        Catalog {
            seed,
            start_date,
            artists,
            albums,
            tracks,
            shows,
            playlists,
            people,
            extras,
        }
    }

    pub fn owner(&self) -> &Person {
        &self.people[OWNER]
    }

    pub fn track_by_uri(&self, uri: &str) -> Option<usize> {
        self.tracks.iter().position(|t| t.uri == uri)
    }

    pub fn album_cover_url(&self, album: usize) -> String {
        art_url(&self.albums[album].art_key)
    }

    pub fn track_cover_url(&self, track: usize) -> String {
        self.album_cover_url(self.tracks[track].album)
    }

    pub fn avatar_url(&self, person: usize) -> String {
        art_url(&self.people[person].avatar_key)
    }

    pub fn playlist_cover_url(&self, playlist: usize) -> String {
        art_url(&self.playlists[playlist].art_key)
    }

    pub fn genre_of_track(&self, track: usize) -> usize {
        self.artists[self.tracks[track].artist].genre
    }

    /// Whether `person` has this track in rotation on window `day`.
    pub fn is_available(&self, person: usize, track: usize, day: i64) -> bool {
        let album = self.tracks[track].album;
        let release_day = (self.albums[album].release_date - self.start_date).num_days();
        day >= release_day && day >= self.people[person].discovery_day[album]
    }

    pub fn all_artists_display(&self, track: usize) -> String {
        let t = &self.tracks[track];
        std::iter::once(t.artist)
            .chain(t.featured.iter().copied())
            .map(|a| self.artists[a].name.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }
}

pub fn art_url(key: &str) -> String {
    format!("/demo-art/{key}")
}

fn build_shows(defs: &[ShowFile], id_rng: &mut Rng, start_date: NaiveDate) -> Vec<Show> {
    defs.iter()
        .map(|def| {
            let id = id_rng.base62_id(22);
            let count = def.episodes.len() as i64;
            let episodes = def
                .episodes
                .iter()
                .enumerate()
                .map(|(i, ep)| {
                    let ep_id = id_rng.base62_id(22);
                    // Newest episode first in the feed; spread releases across the window.
                    let age = i as i64 * 11;
                    Episode {
                        uri: format!("spotify:episode:{ep_id}"),
                        id: ep_id,
                        name: ep.name.clone(),
                        duration_ms: ep.duration_ms,
                        release_date: start_date + Duration::days((count - 1) * 11 - age),
                    }
                })
                .collect();
            Show {
                uri: format!("spotify:show:{id}"),
                art_key: format!("show/{id}"),
                id,
                name: def.name.clone(),
                publisher: def.publisher.clone(),
                cover: def.cover.clone(),
                episodes,
            }
        })
        .collect()
}

fn build_extras(id_rng: &mut Rng, rng: &mut Rng) -> Vec<ExtraUser> {
    let mut order: Vec<usize> = (0..EXTRA_NAMES.len()).collect();
    rng.shuffle(&mut order);
    order
        .into_iter()
        .enumerate()
        .map(|(slot, n)| {
            let id = id_rng.user_id();
            // A few people set a picture; the rest keep Spotify's default.
            let avatar = EXTRA_AVATARS.get(slot).copied();
            ExtraUser {
                uri: format!("spotify:user:{id}"),
                avatar_key: avatar.map(|_| format!("avatar/{id}")),
                id,
                name: EXTRA_NAMES[n].to_string(),
                avatar,
            }
        })
        .collect()
}

fn build_affinity(
    def: &PersonaDef,
    artists: &[Artist],
    tracks: &[Track],
    rng: &mut Rng,
) -> Vec<f64> {
    let artist_pref: Vec<f64> = artists
        .iter()
        .map(|a| {
            let base = def.genre_weights[a.genre];
            if base <= 0.0 {
                return 0.0;
            }
            let fav = if def.favorite_artists.contains(&a.name.as_str()) {
                3.2
            } else {
                rng.range_f64(0.35, 1.4)
            };
            base * fav
        })
        .collect();
    tracks
        .iter()
        .map(|t| {
            let pref = artist_pref[t.artist];
            if pref <= 0.0 {
                return 0.0;
            }
            let track_factor = rng.range_f64(0.25, 1.6);
            let pop_factor = 0.6 + t.popularity as f64 / 100.0;
            let hit_factor = if t.hit { 2.4 } else { 1.0 };
            pref * track_factor * pop_factor * hit_factor
        })
        .collect()
}

fn build_discovery(def: &PersonaDef, albums: &[Album], rng: &mut Rng) -> Vec<i64> {
    albums
        .iter()
        .map(|album| {
            if def.trendsetter {
                // Trendsetters hear things days before everyone else.
                album.buzz_day - rng.range(2, 9)
            } else {
                album.buzz_day + rng.range(0, 19)
            }
        })
        .collect()
}

/// Weighted sampling without replacement.
pub fn weighted_sample(weights: &[f64], count: usize, rng: &mut Rng) -> Vec<usize> {
    let mut w = weights.to_vec();
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        if w.iter().all(|x| *x <= 0.0) {
            break;
        }
        let idx = rng.weighted_index(&w);
        out.push(idx);
        w[idx] = 0.0;
    }
    out
}

pub fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (u8, u8, u8) {
    let h = ((h % 360.0) + 360.0) % 360.0;
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = l - c / 2.0;
    let (r, g, b) = match h {
        h if h < 60.0 => (c, x, 0.0),
        h if h < 120.0 => (x, c, 0.0),
        h if h < 180.0 => (0.0, c, x),
        h if h < 240.0 => (0.0, x, c),
        h if h < 300.0 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    (
        ((r + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    )
}

pub fn hsl_hex(h: f64, s: f64, l: f64) -> String {
    let (r, g, b) = hsl_to_rgb(h, s, l);
    format!("#{r:02x}{g:02x}{b:02x}")
}
