//! Genre-level taste vectors built from cached artist genres.
//!
//! Each artist spreads its log-scaled play weight evenly across its Spotify genres, so an
//! artist tagged with five micro-genres does not outweigh one tagged with a single genre.
//! Similarity blends exact genre labels with the words inside them ("russian trap" and
//! "russian hip hop" still share "russian"), which keeps hyper-specific Spotify genres from
//! reading as total strangers.

use std::collections::HashMap;

use serde::Serialize;

use super::genres::ArtistGenreState;

/// Maximum share of the final match score that genres can take (at full coverage).
pub const GENRE_MAX_BLEND_WEIGHT: f64 = 0.30;
/// Coverage (share of music plays with genre tags) at which genres get their full weight.
pub const GENRE_FULL_TRUST_COVERAGE: f64 = 0.6;
/// Below this coverage, genre similarity is reported but not blended into the match.
pub const GENRE_MIN_COVERAGE: f64 = 0.2;
const EXACT_GENRE_WEIGHT: f64 = 0.65;
const GENRE_TOKEN_WEIGHT: f64 = 0.35;

const TOP_GENRES_PER_FRIEND: usize = 6;
const TOP_ARTISTS_PER_GENRE: usize = 3;
const GENRE_MAP_COLUMNS: usize = 12;
const PAIR_GENRE_ROWS: usize = 8;
const TOP_SHARED_GENRES: usize = 4;

#[inline]
fn play_weight(plays: u64) -> f64 {
    (1.0 + plays as f64).ln()
}

/// How an artist (keyed by name in overlap maps) resolves to genres.
#[derive(Debug, Clone)]
pub(super) enum ArtistGenreLookup {
    Tagged(Vec<String>),
    /// Fetched, but Spotify lists no genres (or does not know the artist).
    Untagged,
    /// Not fetched yet.
    Pending,
    /// Podcast shows and anything else without an artist URI; excluded from coverage.
    NotMusic,
}

pub(super) fn resolve_artist_lookup(
    artist_uri: Option<&str>,
    states: &HashMap<String, ArtistGenreState>,
) -> ArtistGenreLookup {
    let Some(uri) = artist_uri.filter(|u| u.starts_with("spotify:artist:")) else {
        return ArtistGenreLookup::NotMusic;
    };
    match states.get(uri) {
        Some(ArtistGenreState::Known(genres)) if !genres.is_empty() => {
            ArtistGenreLookup::Tagged(genres.clone())
        }
        Some(_) => ArtistGenreLookup::Untagged,
        None => ArtistGenreLookup::Pending,
    }
}

#[derive(Debug, Default)]
pub(super) struct UserGenreVector {
    exact: HashMap<String, f64>,
    tokens: HashMap<String, f64>,
    /// Share of genre-tagged plays per genre (sums to 1 when any genre data exists).
    shares: HashMap<String, f64>,
    contributors: HashMap<String, Vec<(String, u64)>>,
    /// Share of the user's music plays whose artist has at least one genre.
    pub coverage: f64,
}

impl UserGenreVector {
    pub fn is_empty(&self) -> bool {
        self.exact.is_empty()
    }

    pub fn share(&self, genre: &str) -> f64 {
        self.shares.get(genre).copied().unwrap_or(0.0)
    }
}

fn genre_tokens(genre: &str) -> Vec<&str> {
    genre
        .split(|c: char| c.is_whitespace() || c == '-' || c == '/')
        .filter(|t| !t.is_empty())
        .collect()
}

pub(super) fn build_user_genre_vector(
    artist_plays: &HashMap<String, u64>,
    lookups: &HashMap<String, ArtistGenreLookup>,
) -> UserGenreVector {
    let mut vector = UserGenreVector::default();
    let mut music_plays: u64 = 0;
    let mut tagged_plays: u64 = 0;
    let mut raw_shares: HashMap<String, f64> = HashMap::new();

    for (artist, &plays) in artist_plays {
        let genres = match lookups.get(artist) {
            Some(ArtistGenreLookup::Tagged(genres)) => genres,
            Some(ArtistGenreLookup::NotMusic) => continue,
            Some(ArtistGenreLookup::Untagged | ArtistGenreLookup::Pending) | None => {
                music_plays += plays;
                continue;
            }
        };
        music_plays += plays;
        tagged_plays += plays;

        let n = genres.len() as f64;
        let weight = play_weight(plays) / n;
        let raw = plays as f64 / n;
        for genre in genres {
            *vector.exact.entry(genre.clone()).or_insert(0.0) += weight;
            *raw_shares.entry(genre.clone()).or_insert(0.0) += raw;
            vector
                .contributors
                .entry(genre.clone())
                .or_default()
                .push((artist.clone(), plays));

            let tokens = genre_tokens(genre);
            if !tokens.is_empty() {
                let token_weight = weight / tokens.len() as f64;
                for token in tokens {
                    *vector.tokens.entry(token.to_string()).or_insert(0.0) += token_weight;
                }
            }
        }
    }

    if tagged_plays > 0 {
        let total = tagged_plays as f64;
        vector.shares = raw_shares
            .into_iter()
            .map(|(genre, raw)| (genre, raw / total))
            .collect();
    }
    vector.coverage = if music_plays > 0 {
        tagged_plays as f64 / music_plays as f64
    } else {
        0.0
    };
    vector
}

fn cosine(a: &HashMap<String, f64>, b: &HashMap<String, f64>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let norm_a: f64 = a.values().map(|w| w * w).sum::<f64>().sqrt();
    let norm_b: f64 = b.values().map(|w| w * w).sum::<f64>().sqrt();
    if norm_a <= 0.0 || norm_b <= 0.0 {
        return 0.0;
    }
    let (smaller, larger) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let dot: f64 = smaller
        .iter()
        .filter_map(|(k, wa)| larger.get(k).map(|wb| wa * wb))
        .sum();
    // An empty f64 sum is -0.0; keep "no overlap" a clean 0.0.
    if dot <= 0.0 {
        return 0.0;
    }
    (dot / (norm_a * norm_b)).clamp(0.0, 1.0)
}

/// Genre similarity in `[0, 1]`, or `None` when either side has no genre data.
pub(super) fn genre_similarity(a: &UserGenreVector, b: &UserGenreVector) -> Option<f64> {
    if a.is_empty() || b.is_empty() {
        return None;
    }
    let exact = cosine(&a.exact, &b.exact);
    let tokens = cosine(&a.tokens, &b.tokens);
    Some((EXACT_GENRE_WEIGHT * exact + GENRE_TOKEN_WEIGHT * tokens).clamp(0.0, 1.0))
}

/// Weight given to genre similarity in the match score; ramps with the weaker side's coverage.
pub(super) fn genre_blend_weight(coverage_a: f64, coverage_b: f64) -> f64 {
    let coverage = coverage_a.min(coverage_b);
    if coverage < GENRE_MIN_COVERAGE {
        return 0.0;
    }
    GENRE_MAX_BLEND_WEIGHT * (coverage / GENRE_FULL_TRUST_COVERAGE).min(1.0)
}

#[derive(Debug, Clone, Serialize)]
pub struct GenreShare {
    pub genre: String,
    /// Fraction of the friend's genre-tagged plays.
    pub share: f64,
    pub top_artists: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairGenreShare {
    pub genre: String,
    pub share_a: f64,
    pub share_b: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FriendGenreProfile {
    pub friend_uri: String,
    pub friend: String,
    /// Share of music plays whose artist has genre tags.
    pub coverage: f64,
    /// Shares aligned with [`GenreMap::genres`].
    pub shares: Vec<f64>,
    pub top_genres: Vec<GenreShare>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct GenreCoverage {
    pub artists_total: usize,
    pub artists_tagged: usize,
    pub artists_untagged: usize,
    pub artists_pending: usize,
}

/// Friends × genres matrix for the selected timeframe.
#[derive(Debug, Clone, Default, Serialize)]
pub struct GenreMap {
    pub genres: Vec<String>,
    pub friends: Vec<FriendGenreProfile>,
    pub coverage: GenreCoverage,
}

fn sorted_shares(vector: &UserGenreVector) -> Vec<(&String, f64)> {
    let mut shares: Vec<(&String, f64)> = vector.shares.iter().map(|(g, &s)| (g, s)).collect();
    shares.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    shares
}

fn top_genres(vector: &UserGenreVector, detailed: bool) -> Vec<GenreShare> {
    sorted_shares(vector)
        .into_iter()
        .take(if detailed {
            usize::MAX
        } else {
            TOP_GENRES_PER_FRIEND
        })
        .map(|(genre, share)| {
            let mut artists = vector.contributors.get(genre).cloned().unwrap_or_default();
            artists.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            GenreShare {
                genre: genre.clone(),
                share,
                top_artists: artists
                    .into_iter()
                    .take(TOP_ARTISTS_PER_GENRE)
                    .map(|(name, _)| name)
                    .collect(),
            }
        })
        .collect()
}

/// Profiles and comparisons need every genre. Keep the circle-wide matrix small.
pub(super) fn build_genre_map(
    friends: &[(&str, &str, &UserGenreVector)],
    coverage: GenreCoverage,
    detailed: bool,
) -> GenreMap {
    let mut column_scores: HashMap<&str, (f64, usize)> = HashMap::new();
    for (_, _, vector) in friends {
        for (genre, &share) in &vector.shares {
            let entry = column_scores.entry(genre.as_str()).or_insert((0.0, 0));
            entry.0 += share;
            entry.1 += 1;
        }
    }
    let mut columns: Vec<(&str, f64, usize)> = column_scores
        .into_iter()
        .map(|(genre, (score, count))| (genre, score, count))
        .collect();
    // Genres held by more friends first, then by total weight, so the map shows common ground.
    columns.sort_by(|a, b| {
        b.2.min(2)
            .cmp(&a.2.min(2))
            .then_with(|| b.1.total_cmp(&a.1))
            .then_with(|| a.0.cmp(b.0))
    });
    let genres: Vec<String> = columns
        .into_iter()
        .take(GENRE_MAP_COLUMNS)
        .map(|(genre, _, _)| genre.to_string())
        .collect();

    let profiles = friends
        .iter()
        .filter(|(_, _, vector)| !vector.is_empty())
        .map(|(uri, name, vector)| FriendGenreProfile {
            friend_uri: (*uri).to_owned(),
            friend: (*name).to_string(),
            coverage: vector.coverage,
            shares: genres.iter().map(|g| vector.share(g)).collect(),
            top_genres: top_genres(vector, detailed),
        })
        .collect();

    GenreMap {
        genres,
        friends: profiles,
        coverage,
    }
}

/// Per-genre shares for both sides of a pair, strongest combined genres first.
pub(super) fn pair_genre_overlap(
    a: &UserGenreVector,
    b: &UserGenreVector,
    detailed: bool,
) -> Vec<PairGenreShare> {
    let mut rows: Vec<PairGenreShare> = a
        .shares
        .keys()
        .chain(b.shares.keys().filter(|g| !a.shares.contains_key(*g)))
        .map(|genre| PairGenreShare {
            genre: genre.clone(),
            share_a: a.share(genre),
            share_b: b.share(genre),
        })
        .collect();
    rows.sort_by(|x, y| {
        let both_x = x.share_a > 0.0 && x.share_b > 0.0;
        let both_y = y.share_a > 0.0 && y.share_b > 0.0;
        both_y
            .cmp(&both_x)
            .then_with(|| (y.share_a + y.share_b).total_cmp(&(x.share_a + x.share_b)))
            .then_with(|| x.genre.cmp(&y.genre))
    });
    if !detailed {
        rows.truncate(PAIR_GENRE_ROWS);
    }
    rows
}

/// Genres both friends play, ranked by the smaller of the two shares.
pub(super) fn top_shared_genres(a: &UserGenreVector, b: &UserGenreVector) -> Vec<String> {
    let mut shared: Vec<(&String, f64, f64)> = a
        .shares
        .iter()
        .filter_map(|(genre, &sa)| b.shares.get(genre).map(|&sb| (genre, sa.min(sb), sa + sb)))
        .collect();
    shared.sort_by(|x, y| {
        y.1.total_cmp(&x.1)
            .then_with(|| y.2.total_cmp(&x.2))
            .then_with(|| x.0.cmp(y.0))
    });
    shared
        .into_iter()
        .take(TOP_SHARED_GENRES)
        .map(|(genre, _, _)| genre.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookups(entries: &[(&str, &[&str])]) -> HashMap<String, ArtistGenreLookup> {
        entries
            .iter()
            .map(|(artist, genres)| {
                let lookup = if genres.is_empty() {
                    ArtistGenreLookup::Untagged
                } else {
                    ArtistGenreLookup::Tagged(genres.iter().map(|g| g.to_string()).collect())
                };
                (artist.to_string(), lookup)
            })
            .collect()
    }

    fn plays(entries: &[(&str, u64)]) -> HashMap<String, u64> {
        entries.iter().map(|(a, p)| (a.to_string(), *p)).collect()
    }

    #[test]
    fn shares_split_artist_plays_across_genres_and_track_coverage() {
        let lk = lookups(&[
            ("A", &["indie rock", "garage rock"]),
            ("B", &["indie rock"]),
            ("C", &[]),
        ]);
        let v = build_user_genre_vector(&plays(&[("A", 4), ("B", 2), ("C", 2)]), &lk);
        // Tagged plays = 6: indie rock = 4/2 + 2 = 4, garage rock = 2.
        assert!((v.share("indie rock") - 4.0 / 6.0).abs() < 1e-9);
        assert!((v.share("garage rock") - 2.0 / 6.0).abs() < 1e-9);
        assert!((v.coverage - 6.0 / 8.0).abs() < 1e-9);
    }

    #[test]
    fn podcasts_do_not_count_against_coverage() {
        let mut lk = lookups(&[("A", &["techno"])]);
        lk.insert("Some Podcast".to_string(), ArtistGenreLookup::NotMusic);
        let v = build_user_genre_vector(&plays(&[("A", 3), ("Some Podcast", 30)]), &lk);
        assert!((v.coverage - 1.0).abs() < 1e-9);
    }

    #[test]
    fn related_genres_score_above_unrelated_ones() {
        let lk = lookups(&[
            ("RuRap1", &["russian hip hop"]),
            ("RuRap2", &["russian trap"]),
            ("Jazz", &["cool jazz"]),
        ]);
        let a = build_user_genre_vector(&plays(&[("RuRap1", 10)]), &lk);
        let b = build_user_genre_vector(&plays(&[("RuRap2", 10)]), &lk);
        let c = build_user_genre_vector(&plays(&[("Jazz", 10)]), &lk);
        let ab = genre_similarity(&a, &b).unwrap();
        let ac = genre_similarity(&a, &c).unwrap();
        assert!(ab > 0.0, "token overlap should register");
        assert_eq!(ac, 0.0);
        assert!(genre_similarity(&a, &UserGenreVector::default()).is_none());
    }

    #[test]
    fn detailed_genres_include_the_tail_and_one_sided_listens() {
        let lk = lookups(&[
            ("Solo", &["a", "b", "c", "d", "e", "f", "g", "h", "i"]),
            ("Shared", &["j"]),
        ]);
        let a = build_user_genre_vector(&plays(&[("Solo", 9), ("Shared", 1)]), &lk);
        let b = build_user_genre_vector(&plays(&[("Shared", 1)]), &lk);
        assert_eq!(top_genres(&a, false).len(), TOP_GENRES_PER_FRIEND);
        assert_eq!(pair_genre_overlap(&a, &b, false).len(), PAIR_GENRE_ROWS);
        let profiles = build_genre_map(&[("uri", "Alice", &a)], GenreCoverage::default(), true);
        let profile = &profiles.friends[0];
        assert_eq!(profile.friend_uri, "uri");
        assert_eq!(profile.top_genres.len(), 10);
        let rows = pair_genre_overlap(&a, &b, true);
        assert_eq!(rows.len(), 10);
        assert_eq!(rows[0].genre, "j");
        assert!(
            rows[1..]
                .iter()
                .all(|r| r.share_a > 0.0 && r.share_b == 0.0)
        );
    }

    #[test]
    fn genre_map_puts_common_genres_first_and_aligns_shares() {
        let lk = lookups(&[
            ("Shared", &["shoegaze"]),
            ("SoloBig", &["hyperpop"]),
            ("Other", &["dream pop"]),
        ]);
        let a = build_user_genre_vector(&plays(&[("Shared", 2), ("SoloBig", 50)]), &lk);
        let b = build_user_genre_vector(&plays(&[("Shared", 2), ("Other", 4)]), &lk);
        let map = build_genre_map(
            &[("a", "Alice", &a), ("b", "Bob", &b)],
            GenreCoverage::default(),
            false,
        );
        assert_eq!(map.genres[0], "shoegaze");
        for profile in &map.friends {
            assert_eq!(profile.shares.len(), map.genres.len());
        }
    }
}
