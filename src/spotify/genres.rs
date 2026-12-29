//! Artist genre resolution via Spotify's internal `spclient` Extended Metadata service.
//!
//! Why this never calls the public Web API (`api.spotify.com/v1/artists`):
//! - Spotify's public Web API aggressively rate-limits (`429`) and restricts (`403`/deprecated
//!   batch `/v1/artists?ids=`) requests made with librespot's shared client ID, leaving
//!   `artist_genres` empty and poisoning the shared Web API bucket.
//! - Spotify dropped `genre` from the `Artist` metadata protobuf (field 9 is `reserved`), but
//!   its internal `spclient` Extended Metadata service serves weighted per-track genre & style
//!   descriptors (`ExtensionKind::TRACK_DESCRIPTOR`) and artist top tracks (`ExtensionKind::ARTIST_V4`)
//!   in batched protobuf calls with no Web API rate-limit pressure.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::time::Duration;

use anyhow::{Result, anyhow};
use librespot_core::{Error as LibrespotError, SpotifyId, SpotifyUri, error::ErrorKind, session::Session};
use librespot_protocol::{
    extended_metadata::{BatchedEntityRequest, BatchedExtensionResponse, EntityRequest, ExtensionQuery},
    extension_kind::ExtensionKind,
    metadata::Artist as ProtoArtist,
};
use protobuf::{CodedInputStream, EnumOrUnknown, Message};

/// Artists resolved per batch request.
pub const ARTIST_BATCH_LIMIT: usize = 50;
/// Track URIs sent in a single `TRACK_DESCRIPTOR` extended-metadata request.
const DESCRIPTOR_BATCH_LIMIT: usize = 100;
/// Maximum top tracks fetched from `ARTIST_V4` when logged tracks yielded no descriptors.
const FALLBACK_TOP_TRACKS_PER_ARTIST: usize = 3;
/// Maximum genres stored per artist (matching Spotify's typical 1–5 artist genres).
const MAX_GENRES_PER_ARTIST: usize = 5;
/// Minimum descriptor confidence weight to keep.
const MIN_DESCRIPTOR_WEIGHT: f32 = 0.15;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// Non-genre descriptors (moods, activities, vocal types, instruments, languages) that
/// `TRACK_DESCRIPTOR` returns alongside genres. Filtered out so `artist_genres` holds
/// genuine musical genres/subgenres for the Taste Map and overlap scoring.
const NON_GENRE_DESCRIPTORS: &[&str] = &[
    "acoustic guitar",
    "aggressive",
    "angry",
    "anthemic",
    "atmospheric",
    "background",
    "ballad",
    "bittersweet",
    "bouncy",
    "breakup",
    "bright",
    "calm",
    "calming",
    "catchy",
    "chill",
    "chill out",
    "chillout",
    "cinematic",
    "clean",
    "coffee",
    "concentration",
    "cooking",
    "cover",
    "dark",
    "dinner",
    "dramatic",
    "dreamy",
    "driving",
    "drums",
    "electric guitar",
    "emotional",
    "energetic",
    "english",
    "epic",
    "ethereal",
    "explicit",
    "fast",
    "feel good",
    "feel-good",
    "female vocalist",
    "female vocals",
    "fitness",
    "focus",
    "french",
    "german",
    "gritty",
    "groovy",
    "guitar",
    "gym",
    "happy",
    "heartbreak",
    "heavy",
    "hypnotic",
    "instrumental",
    "intense",
    "italian",
    "japanese",
    "korean",
    "late night",
    "live",
    "loud",
    "love",
    "lullaby",
    "lush",
    "male vocalist",
    "male vocals",
    "meditation",
    "melancholic",
    "melancholy",
    "mellow",
    "moody",
    "morning",
    "night",
    "nostalgic",
    "party",
    "peaceful",
    "piano",
    "playful",
    "portuguese",
    "quiet",
    "quirky",
    "rainy day",
    "raw",
    "relaxing",
    "remix",
    "road trip",
    "romantic",
    "running",
    "russian",
    "sad",
    "sensual",
    "sexy",
    "sleep",
    "slow",
    "smooth",
    "soft",
    "spanish",
    "study",
    "summer",
    "synthesizer",
    "upbeat",
    "uplifting",
    "vocals",
    "warm",
    "weird",
    "winter",
    "workout",
];

/// Request to resolve genres for one artist, optionally carrying already-known track URIs
/// from the local database so `TRACK_DESCRIPTOR` can run in a single round-trip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtistGenreQuery {
    pub artist_uri: String,
    pub artist_name: Option<String>,
    pub track_uris: Vec<String>,
}

/// Genres for one artist as reported by Spotify (possibly empty: many artists have none).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtistGenres {
    pub artist_uri: String,
    pub artist_name: Option<String>,
    pub genres: Vec<String>,
}

#[derive(Debug, Default)]
pub struct GenreFetchResult {
    /// Artists Spotify returned (genres may be empty).
    pub found: Vec<ArtistGenres>,
    /// Artist URIs Spotify does not know (404 / invalid URI).
    pub missing: Vec<String>,
}

/// Why a genre request failed, so the sync worker can choose how long to back off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GenreFetchErrorKind {
    RateLimited,
    Unauthorized,
    Forbidden,
    NotFound,
    BadRequest,
    Other,
}

impl GenreFetchErrorKind {
    /// Errors that suggest the endpoint (not the network) is refusing us.
    pub fn is_endpoint_refusal(self) -> bool {
        matches!(self, Self::Forbidden | Self::NotFound | Self::BadRequest)
    }
}

#[derive(Debug)]
pub struct GenreFetchError {
    pub kind: GenreFetchErrorKind,
    pub message: String,
}

impl fmt::Display for GenreFetchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "artist genre fetch failed ({:?}): {}",
            self.kind, self.message
        )
    }
}

impl std::error::Error for GenreFetchError {}

fn is_valid_spotify_id(id: &str) -> bool {
    id.len() == 22 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// Spotify ids are 22-character base62 strings.
fn artist_id_from_uri(uri: &str) -> Option<&str> {
    uri.strip_prefix("spotify:artist:")
        .filter(|id| is_valid_spotify_id(id))
}

fn track_id_from_uri(uri: &str) -> Option<&str> {
    uri.strip_prefix("spotify:track:")
        .filter(|id| is_valid_spotify_id(id))
}

/// Lowercases, trims, collapses whitespace, and de-duplicates genre labels while preserving order.
pub fn normalize_genres<I, S>(genres: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for g in genres {
        let norm = g
            .as_ref()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if !norm.is_empty() && seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    out
}

fn is_era_tag(label: &str) -> bool {
    // Pure decade / year tags like "1990s", "2020s", "90s", "1998" are not genres.
    if let Some(prefix) = label.strip_suffix('s')
        && (prefix.len() == 2 || prefix.len() == 4)
        && prefix.bytes().all(|b| b.is_ascii_digit())
    {
        return true;
    }
    label.len() == 4 && label.bytes().all(|b| b.is_ascii_digit())
}

fn is_non_genre_descriptor(label: &str) -> bool {
    is_era_tag(label) || NON_GENRE_DESCRIPTORS.binary_search(&label).is_ok()
}

/// Parses a `TRACK_DESCRIPTOR` protobuf payload: `{ repeated 1: { 1: word, 2: weight (f32) } }`.
pub(crate) fn parse_track_descriptors(body: &[u8]) -> Result<Vec<(String, f32)>> {
    const ENTRY_TAG: u32 = (1 << 3) | 2;
    const WORD_TAG: u32 = (1 << 3) | 2;
    const WEIGHT_TAG: u32 = (2 << 3) | 5;

    let mut words = Vec::new();
    let mut input = CodedInputStream::from_bytes(body);
    while let Some(tag) = input.read_raw_tag_or_eof()? {
        if tag != ENTRY_TAG {
            skip_proto_field(&mut input, tag)?;
            continue;
        }
        let entry = input.read_bytes()?;
        let mut fields = CodedInputStream::from_bytes(&entry);
        let (mut word, mut weight) = (None, 0.0f32);
        while let Some(tag) = fields.read_raw_tag_or_eof()? {
            match tag {
                WORD_TAG => word = Some(fields.read_string()?),
                WEIGHT_TAG => weight = fields.read_float()?,
                other => skip_proto_field(&mut fields, other)?,
            }
        }
        if let Some(word) = word {
            words.push((word, weight));
        }
    }
    Ok(words)
}

fn skip_proto_field(input: &mut CodedInputStream<'_>, tag: u32) -> Result<()> {
    let wire = protobuf::rt::WireType::new(tag & 7)
        .ok_or_else(|| anyhow!("Invalid protobuf wire type in TRACK_DESCRIPTOR"))?;
    input.skip_field(wire)?;
    Ok(())
}

/// Aggregates weighted `TRACK_DESCRIPTOR` lists from one or more tracks of an artist into
/// ranked, deduplicated artist genres.
pub(crate) fn aggregate_artist_genres<'a>(
    track_descriptors: impl IntoIterator<Item = &'a [(String, f32)]>,
) -> Vec<String> {
    let mut totals: HashMap<String, (f64, usize)> = HashMap::new();

    for descriptors in track_descriptors {
        let mut per_track: HashMap<String, f32> = HashMap::new();
        for (raw_word, weight) in descriptors {
            if !weight.is_finite() || *weight < MIN_DESCRIPTOR_WEIGHT {
                continue;
            }
            let norm = raw_word
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase();
            if norm.is_empty() || is_non_genre_descriptor(&norm) {
                continue;
            }
            let clamped = weight.clamp(0.0, 1.0);
            per_track
                .entry(norm)
                .and_modify(|prev| *prev = prev.max(clamped))
                .or_insert(clamped);
        }
        for (genre, weight) in per_track {
            let entry = totals.entry(genre).or_insert((0.0, 0));
            entry.0 += f64::from(weight);
            entry.1 += 1;
        }
    }

    let mut ranked: Vec<(String, f64)> = totals
        .into_iter()
        .map(|(genre, (weight_sum, track_hits))| {
            // Reward descriptors recurring across multiple tracks of the same artist.
            let consensus_boost = 1.0 + 0.25 * (track_hits.saturating_sub(1) as f64);
            (genre, weight_sum * consensus_boost)
        })
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    normalize_genres(
        ranked
            .into_iter()
            .take(MAX_GENRES_PER_ARTIST)
            .map(|(genre, _)| genre),
    )
}

fn classify_librespot(err: &LibrespotError) -> GenreFetchErrorKind {
    match err.kind {
        ErrorKind::ResourceExhausted => GenreFetchErrorKind::RateLimited,
        ErrorKind::Unauthenticated => GenreFetchErrorKind::Unauthorized,
        ErrorKind::PermissionDenied => GenreFetchErrorKind::Forbidden,
        ErrorKind::NotFound => GenreFetchErrorKind::NotFound,
        ErrorKind::InvalidArgument => GenreFetchErrorKind::BadRequest,
        _ => GenreFetchErrorKind::Other,
    }
}

fn classify_extension_status(status: i32) -> Option<GenreFetchErrorKind> {
    match status {
        0 | 200 | 204 | 404 | 410 => None,
        429 => Some(GenreFetchErrorKind::RateLimited),
        401 => Some(GenreFetchErrorKind::Unauthorized),
        403 => Some(GenreFetchErrorKind::Forbidden),
        400 => Some(GenreFetchErrorKind::BadRequest),
        s if s >= 500 => Some(GenreFetchErrorKind::Other),
        _ => None,
    }
}

async fn fetch_extended_batch(
    session: &Session,
    kind: ExtensionKind,
    uris: &[String],
) -> Result<BatchedExtensionResponse, GenreFetchError> {
    let entity_request = uris
        .iter()
        .map(|uri| EntityRequest {
            entity_uri: uri.clone(),
            query: vec![ExtensionQuery {
                extension_kind: EnumOrUnknown::new(kind),
                ..Default::default()
            }],
            ..Default::default()
        })
        .collect();
    let req = BatchedEntityRequest {
        entity_request,
        ..Default::default()
    };
    match tokio::time::timeout(REQUEST_TIMEOUT, session.spclient().get_extended_metadata(req)).await
    {
        Ok(Ok(resp)) => Ok(resp),
        Ok(Err(e)) => Err(GenreFetchError {
            kind: classify_librespot(&e),
            message: e.to_string(),
        }),
        Err(_) => Err(GenreFetchError {
            kind: GenreFetchErrorKind::Other,
            message: format!(
                "spclient extended metadata timed out after {}s",
                REQUEST_TIMEOUT.as_secs()
            ),
        }),
    }
}

#[derive(Debug, Default)]
pub(crate) struct ParsedDescriptorsBatch {
    pub descriptors: HashMap<String, Vec<(String, f32)>>,
    pub error: Option<GenreFetchError>,
}

/// Extracts `TRACK_DESCRIPTOR` payloads from a `BatchedExtensionResponse`.
///
/// Requires affirmative array presence and valid protobuf payloads so empty/malformed
/// responses never poison the genre cache with `[]` for 60 days.
pub(crate) fn parse_descriptors_batch(
    resp: &BatchedExtensionResponse,
    requested_count: usize,
) -> ParsedDescriptorsBatch {
    let mut out = ParsedDescriptorsBatch::default();
    let mut saw_array = false;
    for array in &resp.extended_metadata {
        if array.extension_kind.enum_value() != Ok(ExtensionKind::TRACK_DESCRIPTOR) {
            continue;
        }
        saw_array = true;
        if let Some(kind) = classify_extension_status(array.header.provider_error_status) {
            out.error = Some(GenreFetchError {
                kind,
                message: format!(
                    "TRACK_DESCRIPTOR provider status {}",
                    array.header.provider_error_status
                ),
            });
            return out;
        }
        for item in &array.extension_data {
            let status = item.header.status_code;
            if let Some(kind) = classify_extension_status(status) {
                out.error = Some(GenreFetchError {
                    kind,
                    message: format!("TRACK_DESCRIPTOR item status {status}"),
                });
                return out;
            }
            if matches!(status, 0 | 200) {
                let Some(any) = item.extension_data.as_ref() else {
                    out.descriptors.entry(item.entity_uri.clone()).or_default();
                    continue;
                };
                match parse_track_descriptors(&any.value) {
                    Ok(parsed) => {
                        out.descriptors.insert(item.entity_uri.clone(), parsed);
                    }
                    Err(err) => {
                        out.error = Some(GenreFetchError {
                            kind: GenreFetchErrorKind::Other,
                            message: format!("Malformed TRACK_DESCRIPTOR protobuf: {err}"),
                        });
                        return out;
                    }
                }
            }
        }
    }
    if requested_count > 0 && !saw_array {
        out.error = Some(GenreFetchError {
            kind: GenreFetchErrorKind::Other,
            message: "TRACK_DESCRIPTOR response omitted extension array".to_string(),
        });
    }
    out
}

#[derive(Debug, Default)]
pub(crate) struct ArtistV4TopTracks {
    pub name: Option<String>,
    pub top_track_uris: Vec<String>,
}

#[derive(Debug, Default)]
pub(crate) struct ParsedArtistsV4Batch {
    pub found: HashMap<String, ArtistV4TopTracks>,
    pub missing: HashSet<String>,
    pub error: Option<GenreFetchError>,
}

/// Extracts canonical artist names and top-track URIs from a batched `ARTIST_V4` response.
pub(crate) fn parse_artists_v4_batch(
    resp: &BatchedExtensionResponse,
    requested_count: usize,
) -> ParsedArtistsV4Batch {
    let mut out = ParsedArtistsV4Batch::default();
    let mut saw_array = false;
    for array in &resp.extended_metadata {
        if array.extension_kind.enum_value() != Ok(ExtensionKind::ARTIST_V4) {
            continue;
        }
        saw_array = true;
        if let Some(kind) = classify_extension_status(array.header.provider_error_status) {
            out.error = Some(GenreFetchError {
                kind,
                message: format!(
                    "ARTIST_V4 provider status {}",
                    array.header.provider_error_status
                ),
            });
            return out;
        }
        for item in &array.extension_data {
            let status = item.header.status_code;
            if matches!(status, 204 | 404 | 410) {
                out.missing.insert(item.entity_uri.clone());
                continue;
            }
            if let Some(kind) = classify_extension_status(status) {
                out.error = Some(GenreFetchError {
                    kind,
                    message: format!("ARTIST_V4 item status {status}"),
                });
                return out;
            }
            if matches!(status, 0 | 200) {
                let Some(any) = item.extension_data.as_ref() else {
                    out.error = Some(GenreFetchError {
                        kind: GenreFetchErrorKind::Other,
                        message: "ARTIST_V4 item missing protobuf payload".to_string(),
                    });
                    return out;
                };
                match ProtoArtist::parse_from_bytes(&any.value) {
                    Ok(proto) => {
                        let name = proto
                            .name
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        let mut seen = HashSet::new();
                        let mut top_track_uris = Vec::new();
                        for group in &proto.top_track {
                            for track in &group.track {
                                if top_track_uris.len() >= FALLBACK_TOP_TRACKS_PER_ARTIST {
                                    break;
                                }
                                if let Ok(id) = SpotifyId::from_raw(track.gid())
                                    && let Ok(uri) = (SpotifyUri::Track { id }).to_uri()
                                    && seen.insert(uri.clone())
                                {
                                    top_track_uris.push(uri);
                                }
                            }
                            if top_track_uris.len() >= FALLBACK_TOP_TRACKS_PER_ARTIST {
                                break;
                            }
                        }
                        out.found.insert(
                            item.entity_uri.clone(),
                            ArtistV4TopTracks {
                                name,
                                top_track_uris,
                            },
                        );
                    }
                    Err(err) => {
                        out.error = Some(GenreFetchError {
                            kind: GenreFetchErrorKind::Other,
                            message: format!("Malformed ARTIST_V4 protobuf: {err}"),
                        });
                        return out;
                    }
                }
            }
        }
    }
    if requested_count > 0 && !saw_array {
        out.error = Some(GenreFetchError {
            kind: GenreFetchErrorKind::Other,
            message: "ARTIST_V4 response omitted extension array".to_string(),
        });
    }
    out
}

async fn fetch_descriptors_for_tracks(
    session: &Session,
    track_uris: &[String],
) -> (HashMap<String, Vec<(String, f32)>>, Option<GenreFetchError>) {
    let mut all = HashMap::new();
    let mut unique: Vec<String> = Vec::with_capacity(track_uris.len());
    let mut seen = HashSet::new();
    for uri in track_uris {
        if track_id_from_uri(uri).is_some() && seen.insert(uri.as_str()) {
            unique.push(uri.clone());
        }
    }

    for chunk in unique.chunks(DESCRIPTOR_BATCH_LIMIT) {
        match fetch_extended_batch(session, ExtensionKind::TRACK_DESCRIPTOR, chunk).await {
            Ok(resp) => {
                let parsed = parse_descriptors_batch(&resp, chunk.len());
                all.extend(parsed.descriptors);
                if let Some(err) = parsed.error {
                    return (all, Some(err));
                }
            }
            Err(err) => return (all, Some(err)),
        }
    }

    (all, None)
}

/// Resolves genres for artists using bside's safe internal `spclient` extended-metadata path
/// (zero calls to the rate-limited public Web API).
///
/// 1. Batch-fetches `TRACK_DESCRIPTOR` for each artist's known logged tracks.
/// 2. For any artist without tracks or whose logged tracks returned no descriptors, batch-fetches
///    `ARTIST_V4` to obtain its top tracks and resolves `TRACK_DESCRIPTOR` for those.
pub async fn fetch_artist_genres_with_tracks(
    session: &Session,
    queries: &[ArtistGenreQuery],
) -> (GenreFetchResult, Option<GenreFetchError>) {
    let mut result = GenreFetchResult::default();
    let mut valid: Vec<ArtistGenreQuery> = Vec::with_capacity(queries.len());
    let mut seen = HashSet::new();

    for q in queries {
        if !seen.insert(q.artist_uri.as_str()) {
            continue;
        }
        if artist_id_from_uri(&q.artist_uri).is_some() {
            valid.push(q.clone());
        } else {
            result.missing.push(q.artist_uri.clone());
        }
    }
    if valid.is_empty() {
        return (result, None);
    }

    // Phase 1: Batch TRACK_DESCRIPTOR for all sample tracks already known from local listens.
    let initial_tracks: Vec<String> = valid
        .iter()
        .flat_map(|q| q.track_uris.iter().cloned())
        .collect();
    let (mut descriptors_by_track, phase1_err) =
        fetch_descriptors_for_tracks(session, &initial_tracks).await;
    if let Some(err) = phase1_err {
        // Save any artists we already resolved from partial batches before stopping early.
        for q in &valid {
            let track_lists: Vec<&[(String, f32)]> = q
                .track_uris
                .iter()
                .filter_map(|u| descriptors_by_track.get(u).map(Vec::as_slice))
                .collect();
            if !track_lists.is_empty() {
                let genres = aggregate_artist_genres(track_lists);
                if !genres.is_empty() {
                    result.found.push(ArtistGenres {
                        artist_uri: q.artist_uri.clone(),
                        artist_name: q.artist_name.clone(),
                        genres,
                    });
                }
            }
        }
        return (result, Some(err));
    }

    // Identify artists that already resolved genres vs those needing ARTIST_V4 top-track fallback.
    let mut fallback_artists: Vec<&ArtistGenreQuery> = Vec::new();
    for q in &valid {
        let track_lists: Vec<&[(String, f32)]> = q
            .track_uris
            .iter()
            .filter_map(|u| descriptors_by_track.get(u).map(Vec::as_slice))
            .collect();
        let genres = aggregate_artist_genres(track_lists);
        if !genres.is_empty() {
            result.found.push(ArtistGenres {
                artist_uri: q.artist_uri.clone(),
                artist_name: q.artist_name.clone(),
                genres,
            });
        } else {
            fallback_artists.push(q);
        }
    }

    if fallback_artists.is_empty() {
        return (result, None);
    }

    // Phase 2: Batch ARTIST_V4 for artists whose logged tracks yielded no genre descriptors.
    let mut artist_v4_info: HashMap<String, ArtistV4TopTracks> = HashMap::new();
    let mut missing_artists: HashSet<String> = HashSet::new();
    let mut phase2_err: Option<GenreFetchError> = None;
    let fallback_uris: Vec<String> = fallback_artists
        .iter()
        .map(|q| q.artist_uri.clone())
        .collect();
    for chunk in fallback_uris.chunks(ARTIST_BATCH_LIMIT) {
        match fetch_extended_batch(session, ExtensionKind::ARTIST_V4, chunk).await {
            Ok(resp) => {
                let parsed = parse_artists_v4_batch(&resp, chunk.len());
                artist_v4_info.extend(parsed.found);
                missing_artists.extend(parsed.missing);
                if let Some(err) = parsed.error {
                    phase2_err = Some(err);
                    break;
                }
            }
            Err(err) => {
                phase2_err = Some(err);
                break;
            }
        }
    }

    // Fetch TRACK_DESCRIPTOR for top tracks of any ARTIST_V4 results we obtained.
    if phase2_err.is_none() {
        let extra_tracks: Vec<String> = artist_v4_info
            .values()
            .flat_map(|info| info.top_track_uris.iter())
            .filter(|uri| !descriptors_by_track.contains_key(*uri))
            .cloned()
            .collect();
        if !extra_tracks.is_empty() {
            let (extra_descriptors, err) =
                fetch_descriptors_for_tracks(session, &extra_tracks).await;
            descriptors_by_track.extend(extra_descriptors);
            phase2_err = err;
        }
    }

    merge_fallback_artists(
        &fallback_artists,
        &artist_v4_info,
        &missing_artists,
        &descriptors_by_track,
        phase2_err.is_some(),
        &mut result,
    );

    (result, phase2_err)
}

/// Merges Phase 2 (`ARTIST_V4` + top-track `TRACK_DESCRIPTOR`) results into `result`.
///
/// Definitive missing artists (`204`/`404`/`410`, or omitted from a healthy `ARTIST_V4` batch
/// with no error) are recorded in `result.missing` so they enter the 7-day retry table instead
/// of starving the `LIMIT 50` pending queue. When `had_phase2_error` is true, affected artists
/// are omitted so they retry on the next cycle.
fn merge_fallback_artists(
    fallback_artists: &[&ArtistGenreQuery],
    artist_v4_info: &HashMap<String, ArtistV4TopTracks>,
    missing_artists: &HashSet<String>,
    descriptors_by_track: &HashMap<String, Vec<(String, f32)>>,
    had_phase2_error: bool,
    result: &mut GenreFetchResult,
) {
    for q in fallback_artists {
        if missing_artists.contains(&q.artist_uri) {
            result.missing.push(q.artist_uri.clone());
            continue;
        }
        let Some(v4) = artist_v4_info.get(&q.artist_uri) else {
            // If Phase 2 completed cleanly and Spotify omitted this artist from the healthy
            // ARTIST_V4 response, mark it `missing` (7-day retry; preserves any prior `ok` row)
            // so unavailable artists never starve the pending queue.
            if !had_phase2_error {
                result.missing.push(q.artist_uri.clone());
            }
            continue;
        };
        if had_phase2_error
            && !v4
                .top_track_uris
                .iter()
                .all(|uri| descriptors_by_track.contains_key(uri))
        {
            continue;
        }
        let artist_name = v4.name.clone().or_else(|| q.artist_name.clone());
        let mut combined_tracks: Vec<&[(String, f32)]> = Vec::new();
        let mut seen_tracks = HashSet::new();
        for uri in q.track_uris.iter().chain(v4.top_track_uris.iter()) {
            if seen_tracks.insert(uri.as_str())
                && let Some(list) = descriptors_by_track.get(uri)
            {
                combined_tracks.push(list.as_slice());
            }
        }
        let genres = aggregate_artist_genres(combined_tracks);
        result.found.push(ArtistGenres {
            artist_uri: q.artist_uri.clone(),
            artist_name,
            genres,
        });
    }
}

/// Fetches genres for up to [`ARTIST_BATCH_LIMIT`] artists via internal `spclient` metadata.
pub async fn fetch_artist_genres(
    session: &Session,
    artist_uris: &[String],
) -> (GenreFetchResult, Option<GenreFetchError>) {
    let queries: Vec<ArtistGenreQuery> = artist_uris
        .iter()
        .map(|uri| ArtistGenreQuery {
            artist_uri: uri.clone(),
            artist_name: None,
            track_uris: Vec::new(),
        })
        .collect();
    fetch_artist_genres_with_tracks(session, &queries).await
}

#[cfg(test)]
mod tests {
    use librespot_protocol::entity_extension_data::EntityExtensionData;
    use librespot_protocol::extended_metadata::EntityExtensionDataArray;
    use librespot_protocol::metadata::{TopTracks, Track as ProtoTrack};
    use protobuf::CodedOutputStream;

    use super::*;

    fn encode_descriptors(pairs: &[(&str, f32)]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut stream = CodedOutputStream::vec(&mut out);
            for &(word, weight) in pairs {
                let mut entry = Vec::new();
                {
                    let mut es = CodedOutputStream::vec(&mut entry);
                    es.write_string(1, word).unwrap();
                    es.write_float(2, weight).unwrap();
                    es.flush().unwrap();
                }
                stream.write_bytes(1, &entry).unwrap();
            }
            stream.flush().unwrap();
        }
        out
    }

    fn make_ext_item(uri: &str, status_code: i32, payload: Option<Vec<u8>>) -> EntityExtensionData {
        let mut item = EntityExtensionData {
            entity_uri: uri.to_string(),
            ..Default::default()
        };
        item.header.mut_or_insert_default().status_code = status_code;
        if let Some(value) = payload {
            item.extension_data.mut_or_insert_default().value = value;
        }
        item
    }

    fn make_ext_array(
        kind: ExtensionKind,
        provider_error_status: i32,
        items: Vec<EntityExtensionData>,
    ) -> EntityExtensionDataArray {
        let mut array = EntityExtensionDataArray {
            extension_kind: EnumOrUnknown::new(kind),
            extension_data: items,
            ..Default::default()
        };
        array.header.mut_or_insert_default().provider_error_status = provider_error_status;
        array
    }

    #[test]
    fn non_genre_blocklist_is_sorted_for_binary_search() {
        for pair in NON_GENRE_DESCRIPTORS.windows(2) {
            assert!(
                pair[0] < pair[1],
                "NON_GENRE_DESCRIPTORS out of order: {:?} >= {:?}",
                pair[0],
                pair[1]
            );
        }
    }

    #[test]
    fn parses_track_descriptor_protobuf_and_aggregates_artist_genres() {
        let bytes1 = encode_descriptors(&[
            ("Indie Rock", 0.91),
            ("dream pop", 0.84),
            ("melancholy", 0.95), // non-genre mood -> filtered
            ("2010s", 0.80),      // decade tag -> filtered
            ("shoegaze", 0.65),
            ("too weak", 0.05),   // below weight threshold -> filtered
        ]);
        let bytes2 = encode_descriptors(&[
            ("dream pop", 0.88),
            ("shoegaze", 0.82),
            ("female vocals", 0.99), // non-genre vocal tag -> filtered
            ("chamber pop", 0.50),
        ]);

        let parsed1 = parse_track_descriptors(&bytes1).expect("parse 1");
        let parsed2 = parse_track_descriptors(&bytes2).expect("parse 2");

        let genres = aggregate_artist_genres([parsed1.as_slice(), parsed2.as_slice()]);
        // "dream pop" and "shoegaze" appear on BOTH tracks so they outrank single-track descriptors.
        assert_eq!(genres[0], "dream pop");
        assert_eq!(genres[1], "shoegaze");
        assert!(genres.contains(&"indie rock".to_string()));
        assert!(genres.contains(&"chamber pop".to_string()));
        assert!(!genres.contains(&"melancholy".to_string()));
        assert!(!genres.contains(&"2010s".to_string()));
        assert!(!genres.contains(&"female vocals".to_string()));
        assert!(!genres.contains(&"too weak".to_string()));
    }

    #[test]
    fn parses_descriptors_batch_and_surfaces_rate_limit_without_dropping_error() {
        let track_uri = "spotify:track:4cOdK2wGLETKBW3PvgPWqT";
        let resp = BatchedExtensionResponse {
            extended_metadata: vec![make_ext_array(
                ExtensionKind::TRACK_DESCRIPTOR,
                0,
                vec![make_ext_item(
                    track_uri,
                    200,
                    Some(encode_descriptors(&[("synth-pop", 0.9)])),
                )],
            )],
            ..Default::default()
        };

        let parsed = parse_descriptors_batch(&resp, 1);
        assert!(parsed.error.is_none());
        assert_eq!(parsed.descriptors[track_uri].len(), 1);
        assert_eq!(parsed.descriptors[track_uri][0].0, "synth-pop");

        let rate_limited = BatchedExtensionResponse {
            extended_metadata: vec![make_ext_array(
                ExtensionKind::TRACK_DESCRIPTOR,
                429,
                Vec::new(),
            )],
            ..Default::default()
        };
        let limited = parse_descriptors_batch(&rate_limited, 1);
        assert_eq!(
            limited.error.expect("429 error").kind,
            GenreFetchErrorKind::RateLimited
        );

        // Missing extension array must fail rather than poisoning cache with empty genres.
        let empty = BatchedExtensionResponse::default();
        assert_eq!(
            parse_descriptors_batch(&empty, 1).error.expect("missing array").kind,
            GenreFetchErrorKind::Other
        );
    }

    #[test]
    fn parses_artist_v4_top_tracks_and_404_missing() {
        let id = SpotifyId::from_base62("0DiWol3AO6WpXZgp0goxAV").unwrap();
        let artist_proto = ProtoArtist {
            name: Some("Daft Punk".to_string()),
            top_track: vec![TopTracks {
                country: Some("US".to_string()),
                track: vec![ProtoTrack {
                    gid: Some(id.to_raw().to_vec()),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        };
        let resp = BatchedExtensionResponse {
            extended_metadata: vec![make_ext_array(
                ExtensionKind::ARTIST_V4,
                0,
                vec![
                    make_ext_item(
                        "spotify:artist:4tZwfgrHOc3mvqYlEYSvVi",
                        200,
                        Some(artist_proto.write_to_bytes().unwrap()),
                    ),
                    make_ext_item("spotify:artist:0000000000000000000000", 404, None),
                ],
            )],
            ..Default::default()
        };

        let parsed = parse_artists_v4_batch(&resp, 2);
        assert!(parsed.error.is_none());
        let info = &parsed.found["spotify:artist:4tZwfgrHOc3mvqYlEYSvVi"];
        assert_eq!(info.name.as_deref(), Some("Daft Punk"));
        assert_eq!(
            info.top_track_uris,
            vec!["spotify:track:0DiWol3AO6WpXZgp0goxAV".to_string()]
        );
        assert!(parsed.missing.contains("spotify:artist:0000000000000000000000"));
    }

    #[test]
    fn artist_v4_204_410_and_healthy_omission_mark_missing_without_starving_queue() {
        let resp = BatchedExtensionResponse {
            extended_metadata: vec![make_ext_array(
                ExtensionKind::ARTIST_V4,
                0,
                vec![
                    make_ext_item("spotify:artist:1111111111111111111111", 204, None),
                    make_ext_item("spotify:artist:2222222222222222222222", 410, None),
                ],
            )],
            ..Default::default()
        };
        let parsed = parse_artists_v4_batch(&resp, 3);
        assert!(parsed.error.is_none());
        assert!(parsed.missing.contains("spotify:artist:1111111111111111111111"));
        assert!(parsed.missing.contains("spotify:artist:2222222222222222222222"));

        // Healthy batch omission (no Phase 2 error) marks omitted artist as missing.
        let omitted = ArtistGenreQuery {
            artist_uri: "spotify:artist:3333333333333333333333".to_string(),
            artist_name: Some("Omitted".to_string()),
            track_uris: vec![],
        };
        let mut healthy_result = GenreFetchResult::default();
        merge_fallback_artists(
            &[&omitted],
            &HashMap::new(),
            &HashSet::new(),
            &HashMap::new(),
            false,
            &mut healthy_result,
        );
        assert_eq!(
            healthy_result.missing,
            vec!["spotify:artist:3333333333333333333333".to_string()]
        );

        // Partial Phase 2 error leaves omitted artist out so it retries on the next cycle.
        let mut failed_result = GenreFetchResult::default();
        merge_fallback_artists(
            &[&omitted],
            &HashMap::new(),
            &HashSet::new(),
            &HashMap::new(),
            true,
            &mut failed_result,
        );
        assert!(failed_result.missing.is_empty());
        assert!(failed_result.found.is_empty());
    }

    #[test]
    fn rejects_non_artist_ids() {
        assert_eq!(
            artist_id_from_uri("spotify:artist:4Z8W4fKeB5YxbusRsdQVPb"),
            Some("4Z8W4fKeB5YxbusRsdQVPb")
        );
        assert_eq!(artist_id_from_uri("spotify:show:abc"), None);
        assert_eq!(artist_id_from_uri("spotify:artist:a,b"), None);
        assert_eq!(artist_id_from_uri("spotify:artist:abc"), None);
        assert_eq!(artist_id_from_uri("spotify:artist:"), None);
    }
}
