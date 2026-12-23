use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::hash::Hash;

use anyhow::Result;
use chrono::{Duration, Utc};
use rusqlite::{params, params_from_iter, types::Value as SqlValue};
use serde::Serialize;

use super::taste_map::{
    ArtistGenreLookup, GenreCoverage, GenreMap, PairGenreShare, UserGenreVector,
    build_genre_map, build_user_genre_vector, genre_blend_weight, genre_similarity,
    pair_genre_overlap, resolve_artist_lookup, top_shared_genres,
};
use super::{Database, RECORDING_KEY};

const ARTIST_SIMILARITY_WEIGHT: f64 = 0.75;
const TRACK_SIMILARITY_WEIGHT: f64 = 0.25;
const TOP_SHARED_ARTISTS_LIMIT: usize = 3;
const BRIDGE_TRACKS_LIMIT: usize = 4;
const BRIDGE_ARTISTS_LIMIT: usize = 4;
const MAX_BRIDGE_TRACKS_PER_ARTIST: usize = 2;

#[inline]
fn play_weight(plays: u64) -> f64 {
    (1.0 + plays as f64).ln()
}

fn weighted_cosine_similarity<K: Eq + Hash>(a: &HashMap<K, u64>, b: &HashMap<K, u64>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }

    let norm_a_sq: f64 = a
        .values()
        .map(|&count| {
            let w = play_weight(count);
            w * w
        })
        .sum();
    let norm_b_sq: f64 = b
        .values()
        .map(|&count| {
            let w = play_weight(count);
            w * w
        })
        .sum();

    let denom = (norm_a_sq * norm_b_sq).sqrt();
    if denom <= 0.0 {
        return 0.0;
    }

    let (smaller, larger) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let dot: f64 = smaller
        .iter()
        .filter_map(|(key, &count_a)| {
            larger
                .get(key)
                .map(|&count_b| play_weight(count_a) * play_weight(count_b))
        })
        .sum();
    // An empty f64 sum is -0.0; keep "no overlap" a clean 0.0.
    if dot <= 0.0 {
        return 0.0;
    }

    (dot / denom).clamp(0.0, 1.0)
}

/// How well two listeners match, and what the match is made of.
struct TasteScore {
    artist_similarity: f64,
    track_similarity: f64,
    genre_similarity: Option<f64>,
    genre_weight: f64,
    genre_coverage: f64,
    compatibility: f64,
}

fn score_taste(
    (artists_a, tracks_a, genres_a): (&HashMap<String, u64>, &HashMap<String, u64>, &UserGenreVector),
    (artists_b, tracks_b, genres_b): (&HashMap<String, u64>, &HashMap<String, u64>, &UserGenreVector),
) -> TasteScore {
    let artist_similarity = weighted_cosine_similarity(artists_a, artists_b);
    let track_similarity = weighted_cosine_similarity(tracks_a, tracks_b);
    let listening_score = if tracks_a.is_empty() && tracks_b.is_empty() {
        artist_similarity
    } else {
        ARTIST_SIMILARITY_WEIGHT * artist_similarity + TRACK_SIMILARITY_WEIGHT * track_similarity
    };

    let genre_sim = genre_similarity(genres_a, genres_b);
    let genre_weight = if genre_sim.is_some() {
        genre_blend_weight(genres_a.coverage, genres_b.coverage)
    } else {
        0.0
    };
    let compatibility = ((1.0 - genre_weight) * listening_score
        + genre_weight * genre_sim.unwrap_or(0.0))
    .clamp(0.0, 1.0);

    TasteScore {
        artist_similarity,
        track_similarity,
        genre_similarity: genre_sim,
        genre_weight,
        genre_coverage: genres_a.coverage.min(genres_b.coverage),
        compatibility,
    }
}

fn map_overlap_counts(a: &HashMap<String, u64>, b: &HashMap<String, u64>) -> (usize, usize) {
    let (smaller, larger) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let shared = smaller.keys().filter(|k| larger.contains_key(*k)).count();
    let union = a.len() + b.len() - shared;
    (shared, union)
}

fn top_shared_artists(
    a: &HashMap<String, u64>,
    b: &HashMap<String, u64>,
    limit: usize,
) -> Vec<String> {
    let (smaller, larger) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let mut shared: Vec<(&str, f64, u64)> = smaller
        .iter()
        .filter_map(|(artist, &count_a)| {
            larger.get(artist).map(|&count_b| {
                let score = play_weight(count_a) * play_weight(count_b);
                (artist.as_str(), score, count_a + count_b)
            })
        })
        .collect();

    shared.sort_by(|x, y| {
        y.1.total_cmp(&x.1)
            .then_with(|| y.2.cmp(&x.2))
            .then_with(|| x.0.cmp(y.0))
    });

    shared
        .into_iter()
        .take(limit)
        .map(|(artist, _, _)| artist.to_string())
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct BridgeTrackRecommendation {
    pub artist_name: String,
    pub track_name: String,
    pub track_uri: String,
    pub target_plays: u64,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct BridgeArtistRecommendation {
    pub artist_name: String,
    pub target_plays: u64,
    pub sample_track_name: String,
    pub sample_track_uri: String,
    pub sample_track_plays: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[allow(dead_code)]
pub struct TasteBridge {
    pub shared_artist_tracks: Vec<BridgeTrackRecommendation>,
    pub core_artists: Vec<BridgeArtistRecommendation>,
}

/// How a recording is shown: names and URI of its most played version.
struct TrackMeta {
    artist_name: String,
    track_name: String,
    track_uri: String,
}

struct UserArtistSummary {
    top_track_uri: String,
    top_track_name: String,
    top_track_plays: u64,
    distinct_tracks: usize,
}

fn build_user_artist_summaries(
    user_tracks: &HashMap<String, u64>,
    track_meta: &HashMap<String, TrackMeta>,
) -> HashMap<String, UserArtistSummary> {
    let mut summaries: HashMap<String, UserArtistSummary> = HashMap::new();
    for (recording, &plays) in user_tracks {
        let Some(TrackMeta { artist_name, track_name, track_uri }) = track_meta.get(recording)
        else {
            continue;
        };
        summaries
            .entry(artist_name.clone())
            .and_modify(|summary| {
                summary.distinct_tracks += 1;
                let better = plays > summary.top_track_plays
                    || (plays == summary.top_track_plays
                        && (track_name.as_str(), track_uri.as_str())
                            < (summary.top_track_name.as_str(), summary.top_track_uri.as_str()));
                if better {
                    summary.top_track_uri = track_uri.clone();
                    summary.top_track_name = track_name.clone();
                    summary.top_track_plays = plays;
                }
            })
            .or_insert_with(|| UserArtistSummary {
                top_track_uri: track_uri.clone(),
                top_track_name: track_name.clone(),
                top_track_plays: plays,
                distinct_tracks: 1,
            });
    }
    summaries
}

/// What a listener came across but skipped. No sign of shared taste, yet nothing to suggest.
#[derive(Default)]
struct SkippedItems {
    artists: HashSet<String>,
    tracks: HashSet<String>,
}

fn build_taste_bridge(
    listener_artists: &HashMap<String, u64>,
    listener_tracks: &HashMap<String, u64>,
    listener_skipped: &SkippedItems,
    target_artists: &HashMap<String, u64>,
    target_tracks: &HashMap<String, u64>,
    target_artist_summaries: &HashMap<String, UserArtistSummary>,
    track_meta: &HashMap<String, TrackMeta>,
) -> TasteBridge {
    // 1. Tracks by already-shared artists that target plays, but listener hasn't tried yet.
    struct TrackCandidate<'a> {
        artist_name: &'a str,
        track_name: &'a str,
        track_uri: &'a str,
        target_plays: u64,
        score: f64,
    }

    let mut track_candidates: Vec<TrackCandidate<'_>> = target_tracks
        .iter()
        .filter_map(|(recording, &target_plays)| {
            if listener_tracks.contains_key(recording)
                || listener_skipped.tracks.contains(recording)
            {
                return None;
            }
            let TrackMeta { artist_name, track_name, track_uri } = track_meta.get(recording)?;
            let &listener_artist_plays = listener_artists.get(artist_name)?;
            let score =
                play_weight(target_plays) * (1.0 + 0.35 * play_weight(listener_artist_plays));
            Some(TrackCandidate {
                artist_name: artist_name.as_str(),
                track_name: track_name.as_str(),
                track_uri: track_uri.as_str(),
                target_plays,
                score,
            })
        })
        .collect();

    track_candidates.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.target_plays.cmp(&a.target_plays))
            .then_with(|| a.track_name.cmp(b.track_name))
            .then_with(|| a.track_uri.cmp(b.track_uri))
    });

    let mut shared_artist_tracks = Vec::with_capacity(BRIDGE_TRACKS_LIMIT);
    let mut per_artist_counts: HashMap<&str, usize> = HashMap::new();
    let mut deferred_indices: Vec<usize> = Vec::new();

    for (idx, cand) in track_candidates.iter().enumerate() {
        if shared_artist_tracks.len() >= BRIDGE_TRACKS_LIMIT {
            break;
        }
        let count = per_artist_counts.entry(cand.artist_name).or_insert(0);
        if *count < MAX_BRIDGE_TRACKS_PER_ARTIST {
            *count += 1;
            shared_artist_tracks.push(BridgeTrackRecommendation {
                artist_name: cand.artist_name.to_string(),
                track_name: cand.track_name.to_string(),
                track_uri: cand.track_uri.to_string(),
                target_plays: cand.target_plays,
            });
        } else {
            deferred_indices.push(idx);
        }
    }

    // If artist diversity cap left empty slots, fill with remaining best candidates.
    for idx in deferred_indices {
        if shared_artist_tracks.len() >= BRIDGE_TRACKS_LIMIT {
            break;
        }
        let cand = &track_candidates[idx];
        shared_artist_tracks.push(BridgeTrackRecommendation {
            artist_name: cand.artist_name.to_string(),
            track_name: cand.track_name.to_string(),
            track_uri: cand.track_uri.to_string(),
            target_plays: cand.target_plays,
        });
    }

    // 2. Target's top core artists that listener hasn't played at all, with target's #1 track.
    let mut artist_candidates: Vec<(&str, u64, &UserArtistSummary)> = target_artists
        .iter()
        .filter_map(|(artist_name, &target_plays)| {
            if listener_artists.contains_key(artist_name)
                || listener_skipped.artists.contains(artist_name)
            {
                return None;
            }
            let summary = target_artist_summaries.get(artist_name)?;
            Some((artist_name.as_str(), target_plays, summary))
        })
        .collect();

    artist_candidates.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.distinct_tracks.cmp(&a.2.distinct_tracks))
            .then_with(|| a.0.cmp(b.0))
    });

    let core_artists = artist_candidates
        .into_iter()
        .take(BRIDGE_ARTISTS_LIMIT)
        .map(|(artist_name, target_plays, summary)| BridgeArtistRecommendation {
            artist_name: artist_name.to_string(),
            target_plays,
            sample_track_name: summary.top_track_name.clone(),
            sample_track_uri: summary.top_track_uri.clone(),
            sample_track_plays: summary.top_track_plays,
        })
        .collect();

    TasteBridge {
        shared_artist_tracks,
        core_artists,
    }
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct FriendPairOverlap {
    pub friend_a: String,
    pub friend_b: String,
    pub shared_artists: usize,
    pub total_union_artists: usize,
    pub artist_jaccard: f64,
    pub artist_similarity: f64,
    pub shared_tracks: usize,
    pub total_union_tracks: usize,
    pub track_jaccard: f64,
    pub track_similarity: f64,
    /// Genre-vector similarity; `None` until both friends have genre-tagged artists.
    pub genre_similarity: Option<f64>,
    /// Share of the match score taken by genres (0 when coverage is too thin).
    pub genre_weight: f64,
    /// The weaker friend's share of music plays with genre tags.
    pub genre_coverage: f64,
    pub compatibility_score: f64,
    pub top_shared_artists: Vec<String>,
    pub top_shared_genres: Vec<String>,
    pub genre_overlap: Vec<PairGenreShare>,
    pub bridge_for_a: TasteBridge,
    pub bridge_for_b: TasteBridge,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct SharedItem {
    pub name: String,
    pub friends: Vec<String>,
    pub total_plays: i64,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct TrendsetterTrack {
    pub artist_name: String,
    pub track_name: String,
    pub track_uri: String,
    pub friends_who_played: Vec<String>,
    /// `None` when the earliest play comes from someone's Spotify history: what the others
    /// played back then is not known, so nobody was provably first.
    pub first_player_name: Option<String>,
    pub first_played_ms: i64,
    pub total_plays: i64,
}

#[derive(Debug, Clone, Serialize)]
#[allow(dead_code)]
pub struct OverlapReport {
    pub friend_pairs: Vec<FriendPairOverlap>,
    pub shared_artists: Vec<(String, Vec<String>, i64)>,
    pub shared_tracks: Vec<TrendsetterTrack>,
    pub trendsetter_leaderboard: Vec<(String, i64)>,
    pub genre_map: GenreMap,
}

impl Database {
    #[allow(dead_code)]
    pub fn query_overlap(
        &self,
        days: Option<i64>,
        friends_filter: &[String],
    ) -> Result<OverlapReport> {
        let since_ms = days
            .map(|d| (Utc::now() - Duration::days(d)).timestamp_millis())
            .unwrap_or(0);

        let mut bind_values: Vec<SqlValue> = vec![SqlValue::Integer(since_ms)];
        let user_clause =
            self.build_user_ids_filter_sql(friends_filter, "e.user_id", &mut bind_values)?;

        let sql = format!(
            "
            SELECT u.user_uri, u.user_name, t.artist_name, t.track_uri, t.track_name, e.played_at_ms, t.artist_uri,
                   COALESCE(e.was_skipped, 0), {RECORDING_KEY}, e.imported
            FROM listen_events e
            JOIN users u ON u.id = e.user_id
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?
              AND {user_clause}
            ORDER BY e.played_at_ms ASC
            "
        );
        let mut stmt = self.conn.prepare(&sql)?;

        let mut friend_names: HashMap<String, String> = HashMap::new();
        let mut friend_artists: HashMap<String, HashMap<String, u64>> = HashMap::new();
        let mut friend_tracks: HashMap<String, HashMap<String, u64>> = HashMap::new();
        let mut friend_skipped: HashMap<String, SkippedItems> = HashMap::new();
        // artist_name -> artist_uri (first non-empty seen), used to look up cached genres.
        let mut artist_uris: HashMap<String, String> = HashMap::new();

        // artist_name -> (set of user_uris, total plays)
        let mut artist_agg: HashMap<String, (BTreeSet<String>, i64)> = HashMap::new();

        struct TrackAgg {
            artist_name: String,
            // track_uri -> (track_name, plays)
            versions: HashMap<String, (String, i64)>,
            users: BTreeSet<String>,
            first_user_uri: String,
            first_imported: bool,
            first_played_ms: i64,
            total_plays: i64,
        }
        // Keyed by recording, like every track count here.
        let mut track_agg: HashMap<String, TrackAgg> = HashMap::new();

        let rows = stmt.query_map(params_from_iter(bind_values.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, bool>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, bool>(9)?,
            ))
        })?;

        for row in rows {
            let (
                user_uri,
                user_name,
                artist_name,
                track_uri,
                track_name,
                played_at_ms,
                artist_uri,
                skipped,
                recording,
                imported,
            ) = row?;
            if skipped {
                let items = friend_skipped.entry(user_uri).or_default();
                items.artists.insert(artist_name);
                items.tracks.insert(recording);
                continue;
            }
            if let Some(uri) = artist_uri.filter(|u| !u.is_empty()) {
                artist_uris.entry(artist_name.clone()).or_insert(uri);
            }

            // Rows are ordered by played_at_ms ASC, so inserting keeps the latest known display name.
            friend_names.insert(user_uri.clone(), user_name);
            *friend_artists
                .entry(user_uri.clone())
                .or_default()
                .entry(artist_name.clone())
                .or_insert(0) += 1;
            *friend_tracks
                .entry(user_uri.clone())
                .or_default()
                .entry(recording.clone())
                .or_insert(0) += 1;

            let artist_entry = artist_agg
                .entry(artist_name.clone())
                .or_insert_with(|| (BTreeSet::new(), 0));
            artist_entry.0.insert(user_uri.clone());
            artist_entry.1 += 1;

            let track_entry = track_agg.entry(recording).or_insert_with(|| TrackAgg {
                artist_name,
                versions: HashMap::new(),
                users: BTreeSet::new(),
                first_user_uri: user_uri.clone(),
                first_imported: imported,
                first_played_ms: played_at_ms,
                total_plays: 0,
            });
            track_entry.users.insert(user_uri.clone());
            if played_at_ms < track_entry.first_played_ms {
                track_entry.first_played_ms = played_at_ms;
                track_entry.first_user_uri = user_uri;
                track_entry.first_imported = imported;
            }
            track_entry.total_plays += 1;
            track_entry.versions.entry(track_uri).or_insert((track_name, 0)).1 += 1;
        }

        let mut user_uris: Vec<String> = friend_names.keys().cloned().collect();
        user_uris.sort_by(|a, b| {
            let na = friend_names.get(a).map(String::as_str).unwrap_or("");
            let nb = friend_names.get(b).map(String::as_str).unwrap_or("");
            na.to_lowercase()
                .cmp(&nb.to_lowercase())
                .then_with(|| a.cmp(b))
        });

        let mut track_meta: HashMap<String, TrackMeta> = track_agg
            .iter()
            .filter_map(|(recording, agg)| {
                let (track_uri, (track_name, _)) = agg
                    .versions
                    .iter()
                    .max_by_key(|(uri, (_, plays))| (*plays, Reverse(*uri)))?;
                let meta = TrackMeta {
                    artist_name: agg.artist_name.clone(),
                    track_name: track_name.clone(),
                    track_uri: track_uri.clone(),
                };
                Some((recording.clone(), meta))
            })
            .collect();

        let user_artist_summaries: HashMap<String, HashMap<String, UserArtistSummary>> = user_uris
            .iter()
            .map(|uri| {
                let summary = build_user_artist_summaries(&friend_tracks[uri], &track_meta);
                (uri.clone(), summary)
            })
            .collect();

        let genre_states = self.artist_genre_states_since(since_ms)?;
        let mut genre_coverage = GenreCoverage::default();
        let artist_lookups: HashMap<String, ArtistGenreLookup> = artist_agg
            .keys()
            .map(|artist| {
                let lookup =
                    resolve_artist_lookup(artist_uris.get(artist).map(String::as_str), &genre_states);
                match &lookup {
                    ArtistGenreLookup::Tagged(_) => genre_coverage.artists_tagged += 1,
                    ArtistGenreLookup::Untagged => genre_coverage.artists_untagged += 1,
                    ArtistGenreLookup::Pending => genre_coverage.artists_pending += 1,
                    ArtistGenreLookup::NotMusic => {}
                }
                (artist.clone(), lookup)
            })
            .collect();
        genre_coverage.artists_total = genre_coverage.artists_tagged
            + genre_coverage.artists_untagged
            + genre_coverage.artists_pending;

        let genre_vectors: HashMap<String, UserGenreVector> = user_uris
            .iter()
            .map(|uri| {
                (
                    uri.clone(),
                    build_user_genre_vector(&friend_artists[uri], &artist_lookups),
                )
            })
            .collect();
        let genre_map = {
            let ordered: Vec<(&str, &UserGenreVector)> = user_uris
                .iter()
                .map(|uri| (friend_names[uri].as_str(), &genre_vectors[uri]))
                .collect();
            build_genre_map(&ordered, genre_coverage)
        };

        let nothing_skipped = SkippedItems::default();
        let skipped_by = |uri: &str| friend_skipped.get(uri).unwrap_or(&nothing_skipped);

        let mut friend_pairs = Vec::new();
        for i in 0..user_uris.len() {
            for j in (i + 1)..user_uris.len() {
                let ua = &user_uris[i];
                let ub = &user_uris[j];
                let artists_a = &friend_artists[ua];
                let artists_b = &friend_artists[ub];
                let (shared_a, union_a) = map_overlap_counts(artists_a, artists_b);
                let artist_jaccard = if union_a > 0 {
                    shared_a as f64 / union_a as f64
                } else {
                    0.0
                };

                let tracks_a = &friend_tracks[ua];
                let tracks_b = &friend_tracks[ub];
                let (shared_t, union_t) = map_overlap_counts(tracks_a, tracks_b);
                let track_jaccard = if union_t > 0 {
                    shared_t as f64 / union_t as f64
                } else {
                    0.0
                };

                let genres_a = &genre_vectors[ua];
                let genres_b = &genre_vectors[ub];
                let score = score_taste(
                    (artists_a, tracks_a, genres_a),
                    (artists_b, tracks_b, genres_b),
                );
                let top_shared = top_shared_artists(artists_a, artists_b, TOP_SHARED_ARTISTS_LIMIT);
                let bridge_for_a = build_taste_bridge(
                    artists_a,
                    tracks_a,
                    skipped_by(ua),
                    artists_b,
                    tracks_b,
                    &user_artist_summaries[ub],
                    &track_meta,
                );
                let bridge_for_b = build_taste_bridge(
                    artists_b,
                    tracks_b,
                    skipped_by(ub),
                    artists_a,
                    tracks_a,
                    &user_artist_summaries[ua],
                    &track_meta,
                );

                friend_pairs.push(FriendPairOverlap {
                    friend_a: friend_names[ua].clone(),
                    friend_b: friend_names[ub].clone(),
                    shared_artists: shared_a,
                    total_union_artists: union_a,
                    artist_jaccard,
                    artist_similarity: score.artist_similarity,
                    shared_tracks: shared_t,
                    total_union_tracks: union_t,
                    track_jaccard,
                    track_similarity: score.track_similarity,
                    genre_similarity: score.genre_similarity,
                    genre_weight: score.genre_weight,
                    genre_coverage: score.genre_coverage,
                    compatibility_score: score.compatibility,
                    top_shared_artists: top_shared,
                    top_shared_genres: top_shared_genres(genres_a, genres_b),
                    genre_overlap: pair_genre_overlap(genres_a, genres_b),
                    bridge_for_a,
                    bridge_for_b,
                });
            }
        }
        friend_pairs.sort_by(|a, b| {
            b.compatibility_score
                .total_cmp(&a.compatibility_score)
                .then_with(|| b.shared_tracks.cmp(&a.shared_tracks))
                .then_with(|| b.shared_artists.cmp(&a.shared_artists))
                .then_with(|| a.friend_a.cmp(&b.friend_a))
                .then_with(|| a.friend_b.cmp(&b.friend_b))
        });

        let mut shared_artists: Vec<(String, Vec<String>, i64)> = artist_agg
            .into_iter()
            .filter(|(_, (users, _))| users.len() >= 2)
            .map(|(artist, (users, total_plays))| {
                let mut names: Vec<String> = users
                    .into_iter()
                    .filter_map(|u| friend_names.get(&u).cloned())
                    .collect();
                names.sort();
                (artist, names, total_plays)
            })
            .collect();
        shared_artists.sort_by(|a, b| {
            b.1.len()
                .cmp(&a.1.len())
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
        });

        let mut shared_tracks: Vec<TrendsetterTrack> = Vec::new();
        let mut trendsetter_counts: BTreeMap<String, i64> = BTreeMap::new();
        for (recording, agg) in track_agg {
            if agg.users.len() < 2 {
                continue;
            }
            let Some(meta) = track_meta.remove(&recording) else {
                continue;
            };
            let mut friends_who_played: Vec<String> = agg
                .users
                .into_iter()
                .filter_map(|u| friend_names.get(&u).cloned())
                .collect();
            friends_who_played.sort();

            let first_player_name = (!agg.first_imported).then(|| {
                friend_names
                    .get(&agg.first_user_uri)
                    .cloned()
                    .unwrap_or(agg.first_user_uri)
            });
            if let Some(name) = &first_player_name {
                *trendsetter_counts.entry(name.clone()).or_insert(0) += 1;
            }

            shared_tracks.push(TrendsetterTrack {
                artist_name: meta.artist_name,
                track_name: meta.track_name,
                track_uri: meta.track_uri,
                friends_who_played,
                first_player_name,
                first_played_ms: agg.first_played_ms,
                total_plays: agg.total_plays,
            });
        }
        shared_tracks.sort_by(|a, b| {
            b.friends_who_played
                .len()
                .cmp(&a.friends_who_played.len())
                .then_with(|| b.total_plays.cmp(&a.total_plays))
                .then_with(|| a.first_played_ms.cmp(&b.first_played_ms))
        });

        let mut trendsetter_leaderboard: Vec<(String, i64)> =
            trendsetter_counts.into_iter().collect();
        trendsetter_leaderboard.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

        Ok(OverlapReport {
            friend_pairs,
            shared_artists,
            shared_tracks,
            trendsetter_leaderboard,
            genre_map,
        })
    }

    /// Everyone's compatibility with `user_id` since `since_ms`, keyed by user id.
    ///
    /// Scores the same plays the same way as [`Self::query_overlap`], but only the pairs that
    /// involve this one listener and without the rest of the report.
    pub(super) fn compatibility_with(
        &self,
        user_id: i64,
        since_ms: i64,
    ) -> Result<HashMap<i64, f64>> {
        #[derive(Default)]
        struct Plays {
            artists: HashMap<String, u64>,
            tracks: HashMap<String, u64>,
        }

        let mut plays: HashMap<i64, Plays> = HashMap::new();
        let mut artist_uris: HashMap<String, String> = HashMap::new();
        let mut stmt = self.conn.prepare(&format!(
            "
            SELECT e.user_id, {RECORDING_KEY}, t.artist_name, t.artist_uri
            FROM listen_events e
            JOIN tracks t ON t.id = e.track_id
            WHERE e.played_at_ms >= ?1
              AND COALESCE(e.was_skipped, 0) = 0
            ORDER BY e.played_at_ms ASC
            "
        ))?;
        let mut rows = stmt.query(params![since_ms])?;
        while let Some(row) = rows.next()? {
            let artist_name: String = row.get(2)?;
            if let Some(uri) = row.get::<_, Option<String>>(3)?.filter(|u| !u.is_empty()) {
                artist_uris.entry(artist_name.clone()).or_insert(uri);
            }
            let user = plays.entry(row.get(0)?).or_default();
            *user.tracks.entry(row.get(1)?).or_insert(0) += 1;
            *user.artists.entry(artist_name).or_insert(0) += 1;
        }
        let Some(own) = plays.remove(&user_id) else {
            return Ok(HashMap::new());
        };

        let genre_states = self.artist_genre_states_since(since_ms)?;
        let lookups: HashMap<String, ArtistGenreLookup> = plays
            .values()
            .chain([&own])
            .flat_map(|p| p.artists.keys())
            .map(|artist| {
                let uri = artist_uris.get(artist).map(String::as_str);
                (artist.clone(), resolve_artist_lookup(uri, &genre_states))
            })
            .collect();

        let own_genres = build_user_genre_vector(&own.artists, &lookups);
        Ok(plays
            .iter()
            .map(|(&id, other)| {
                let genres = build_user_genre_vector(&other.artists, &lookups);
                let score = score_taste(
                    (&own.artists, &own.tracks, &own_genres),
                    (&other.artists, &other.tracks, &genres),
                );
                (id, score.compatibility)
            })
            .collect())
    }
}
