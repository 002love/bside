//! Track lyrics retrieval with Spotify `color-lyrics` primary lookup and LRCLIB fallback.
//!
//! Spotify's `color-lyrics/v2/track/{id}` endpoint uses the active librespot session's
//! `spclient` access point, `login5` bearer token, and `client-token`. When Spotify has no
//! lyrics for a track (or returns an auth/region error, or only unsynced lines), we fall
//! back to LRCLIB (`https://lrclib.net/api`) using track metadata.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow};
use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, HeaderName, HeaderValue};
use http::{Method, Request};
use librespot_core::{Error as LibrespotError, error::ErrorKind, session::Session, spclient::CLIENT_TOKEN};
use serde::{Deserialize, Deserializer, Serialize};
use tokio::sync::RwLock;

const SPOTIFY_LYRICS_TIMEOUT: Duration = Duration::from_secs(8);
const LRCLIB_TIMEOUT: Duration = Duration::from_secs(7);
const LRCLIB_BASE_URL: &str = "https://lrclib.net/api";
const APP_PLATFORM_HEADER: HeaderName = HeaderName::from_static("app-platform");
const LRCLIB_USER_AGENT: &str = concat!(
    "bside/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/002love/bside)"
);

const CACHE_MAX_ENTRIES: usize = 256;
const CACHE_POSITIVE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const CACHE_NEGATIVE_TTL: Duration = Duration::from_secs(10 * 60);
const LRCLIB_DURATION_TOLERANCE_SECS: f64 = 5.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LyricsSyncType {
    Synced,
    Unsynced,
    Instrumental,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LyricsSource {
    Spotify,
    Lrclib,
    Demo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricLine {
    /// Start time in milliseconds for synced lines, or `None` for unsynced lines.
    pub start_time_ms: Option<i64>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackLyrics {
    pub track_uri: String,
    pub sync_type: LyricsSyncType,
    pub lines: Vec<LyricLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<LyricsSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default)]
    pub is_rtl: bool,
    pub cached: bool,
}

impl TrackLyrics {
    pub fn empty(track_uri: impl Into<String>) -> Self {
        Self {
            track_uri: track_uri.into(),
            sync_type: LyricsSyncType::None,
            lines: Vec::new(),
            source: None,
            provider: None,
            language: None,
            is_rtl: false,
            cached: false,
        }
    }

    pub fn has_content(&self) -> bool {
        !matches!(self.sync_type, LyricsSyncType::None)
    }
}

#[derive(Debug, Clone, Default)]
pub struct LyricsQuery {
    pub track_uri: String,
    pub track_name: Option<String>,
    pub artist_name: Option<String>,
    pub album_name: Option<String>,
    pub duration_ms: Option<i64>,
}

struct CachedLyricsEntry {
    lyrics: TrackLyrics,
    inserted_at: Instant,
    expires_at: Instant,
}

/// Bounded in-memory TTL cache for track lyrics, keyed by `track_uri`.
pub struct LyricsCache {
    entries: RwLock<HashMap<String, CachedLyricsEntry>>,
}

impl Default for LyricsCache {
    fn default() -> Self {
        Self::new()
    }
}

impl LyricsCache {
    pub fn new() -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
        }
    }

    pub async fn get(&self, track_uri: &str) -> Option<TrackLyrics> {
        let now = Instant::now();
        {
            let guard = self.entries.read().await;
            if let Some(entry) = guard.get(track_uri) {
                if now < entry.expires_at {
                    let mut hit = entry.lyrics.clone();
                    hit.cached = true;
                    return Some(hit);
                }
            } else {
                return None;
            }
        }
        // Expired entry: prune lazily under write lock.
        let mut guard = self.entries.write().await;
        if let Some(entry) = guard.get(track_uri)
            && now >= entry.expires_at
        {
            guard.remove(track_uri);
        }
        None
    }

    pub async fn put(&self, mut lyrics: TrackLyrics) {
        let now = Instant::now();
        let ttl = if lyrics.has_content() {
            CACHE_POSITIVE_TTL
        } else {
            CACHE_NEGATIVE_TTL
        };
        lyrics.cached = false;
        let key = lyrics.track_uri.clone();

        let mut guard = self.entries.write().await;
        if guard.len() >= CACHE_MAX_ENTRIES && !guard.contains_key(&key) {
            // Drop expired entries first; if still at capacity, evict the oldest entry.
            guard.retain(|_, v| now < v.expires_at);
            if guard.len() >= CACHE_MAX_ENTRIES
                && let Some(oldest_key) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.inserted_at)
                    .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        }
        guard.insert(
            key,
            CachedLyricsEntry {
                lyrics,
                inserted_at: now,
                expires_at: now + ttl,
            },
        );
    }

    pub async fn clear(&self) {
        self.entries.write().await.clear();
    }
}

/// Builds a shared `reqwest::Client` configured for LRCLIB lookups.
pub fn build_lrclib_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(LRCLIB_TIMEOUT)
        .user_agent(LRCLIB_USER_AGENT)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// Extracts the 22-character base62 Spotify track id from `spotify:track:<id>`.
pub fn track_id_from_uri(uri: &str) -> Option<&str> {
    uri.trim()
        .strip_prefix("spotify:track:")
        .filter(|id| id.len() == 22 && id.chars().all(|c| c.is_ascii_alphanumeric()))
}

// ---------------------------------------------------------------------------
// Spotify color-lyrics deserialization & parsing
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpotifyColorLyricsEnvelope {
    lyrics: Option<SpotifyLyricsPayload>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpotifyLyricsPayload {
    #[serde(default)]
    sync_type: String,
    #[serde(default)]
    lines: Vec<SpotifyLyricLine>,
    #[serde(default)]
    provider: Option<String>,
    #[serde(default)]
    provider_display_name: Option<String>,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    is_rtl_language: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpotifyLyricLine {
    #[serde(default, deserialize_with = "deserialize_opt_i64_flexible")]
    start_time_ms: Option<i64>,
    #[serde(default)]
    words: String,
}

fn deserialize_opt_i64_flexible<'de, D>(deserializer: D) -> std::result::Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum StringOrInt {
        Int(i64),
        UInt(u64),
        Str(String),
    }

    let raw = Option::<StringOrInt>::deserialize(deserializer)?;
    match raw {
        None => Ok(None),
        Some(StringOrInt::Int(v)) => Ok(Some(v)),
        Some(StringOrInt::UInt(v)) => Ok(i64::try_from(v).ok()),
        Some(StringOrInt::Str(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(trimmed.parse::<i64>().ok())
            }
        }
    }
}

fn non_empty_trimmed(opt: Option<String>) -> Option<String> {
    opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn normalize_synced_lines(mut lines: Vec<LyricLine>) -> Vec<LyricLine> {
    lines.sort_by_key(|line| line.start_time_ms.unwrap_or(0));

    // Trim leading empty/spacer lines.
    while lines
        .first()
        .is_some_and(|line| line.text.trim().is_empty())
    {
        lines.remove(0);
    }
    // Trim trailing empty/spacer lines.
    while lines
        .last()
        .is_some_and(|line| line.text.trim().is_empty())
    {
        lines.pop();
    }

    // Collapse consecutive empty instrumental markers so there is at most one between sections.
    let mut out = Vec::with_capacity(lines.len());
    let mut prev_empty = false;
    for line in lines {
        let is_empty = line.text.trim().is_empty();
        if is_empty && prev_empty {
            continue;
        }
        prev_empty = is_empty;
        out.push(line);
    }
    out
}

fn normalize_unsynced_lines(raw_lines: impl IntoIterator<Item = String>) -> Vec<LyricLine> {
    let mut out = Vec::new();
    let mut prev_blank = true;
    for raw in raw_lines {
        let text = raw.trim().to_string();
        if text.is_empty() {
            if !prev_blank {
                out.push(LyricLine {
                    start_time_ms: None,
                    text: String::new(),
                });
                prev_blank = true;
            }
        } else {
            out.push(LyricLine {
                start_time_ms: None,
                text,
            });
            prev_blank = false;
        }
    }
    while out.last().is_some_and(|l| l.text.is_empty()) {
        out.pop();
    }
    out
}

/// Parses Spotify's `/color-lyrics/v2/track/{id}` JSON payload.
pub fn parse_spotify_color_lyrics(track_uri: &str, body: &[u8]) -> Result<TrackLyrics> {
    let envelope: SpotifyColorLyricsEnvelope = serde_json::from_slice(body)
        .map_err(|e| anyhow!("Failed to decode Spotify color-lyrics JSON: {e}"))?;

    let Some(payload) = envelope.lyrics else {
        return Ok(TrackLyrics::empty(track_uri));
    };

    let sync_upper = payload.sync_type.trim().to_ascii_uppercase();
    let is_synced = matches!(sync_upper.as_str(), "LINE_SYNCED" | "SYLLABLE_SYNCED");

    let lines = if is_synced {
        let raw: Vec<LyricLine> = payload
            .lines
            .into_iter()
            .filter_map(|line| {
                let ms = line.start_time_ms?.max(0);
                let text = line.words.trim().to_string();
                Some(LyricLine {
                    start_time_ms: Some(ms),
                    text,
                })
            })
            .collect();
        normalize_synced_lines(raw)
    } else {
        normalize_unsynced_lines(payload.lines.into_iter().map(|line| line.words))
    };

    let has_text = lines.iter().any(|l| !l.text.trim().is_empty());
    if !has_text {
        return Ok(TrackLyrics::empty(track_uri));
    }

    let provider = non_empty_trimmed(payload.provider_display_name)
        .or_else(|| non_empty_trimmed(payload.provider));
    let language = non_empty_trimmed(payload.language);

    Ok(TrackLyrics {
        track_uri: track_uri.to_string(),
        sync_type: if is_synced {
            LyricsSyncType::Synced
        } else {
            LyricsSyncType::Unsynced
        },
        lines,
        source: Some(LyricsSource::Spotify),
        provider,
        language,
        is_rtl: payload.is_rtl_language,
        cached: false,
    })
}

// ---------------------------------------------------------------------------
// LRC / LRCLIB parsing
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LrclibRecord {
    #[serde(default)]
    track_name: Option<String>,
    #[serde(default)]
    artist_name: Option<String>,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    instrumental: Option<bool>,
    #[serde(default)]
    plain_lyrics: Option<String>,
    #[serde(default)]
    synced_lyrics: Option<String>,
}

/// Parses `[mm:ss]`, `[mm:ss.xx]`, or `[mm:ss.xxx]` inside brackets into milliseconds.
fn parse_lrc_timestamp(tag: &str) -> Option<i64> {
    let (min_str, sec_part) = tag.split_once(':')?;
    if min_str.is_empty() || !min_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let minutes: i64 = min_str.parse().ok()?;

    let (sec_str, frac_ms) = match sec_part.split_once('.').or_else(|| sec_part.split_once(':')) {
        Some((s, frac)) => {
            if frac.is_empty() || !frac.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let ms = match frac.len() {
                1 => frac.parse::<i64>().ok()? * 100,
                2 => frac.parse::<i64>().ok()? * 10,
                3 => frac.parse::<i64>().ok()?,
                _ => frac[..3].parse::<i64>().ok()?,
            };
            (s, ms)
        }
        None => (sec_part, 0),
    };

    if sec_str.is_empty() || !sec_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let seconds: i64 = sec_str.parse().ok()?;
    if seconds >= 60 {
        return None;
    }

    Some(minutes * 60_000 + seconds * 1_000 + frac_ms)
}

/// Parses an LRC document into timestamped [`LyricLine`] entries sorted by `start_time_ms`.
pub fn parse_lrc(lrc: &str) -> Vec<LyricLine> {
    let mut offset_ms: i64 = 0;
    let mut entries: Vec<LyricLine> = Vec::new();

    for raw_line in lrc.lines() {
        let mut rest = raw_line.trim();
        if rest.is_empty() {
            continue;
        }

        // Check for standalone `[offset:+/-ms]` metadata tag.
        if let Some(inner) = rest.strip_prefix('[').and_then(|s| s.strip_suffix(']'))
            && let Some((key, val)) = inner.split_once(':')
            && key.trim().eq_ignore_ascii_case("offset")
        {
            if let Ok(parsed) = val.trim().parse::<i64>() {
                offset_ms = parsed;
            }
            continue;
        }

        let mut timestamps = Vec::new();
        while let Some(after_open) = rest.strip_prefix('[') {
            let Some(close_idx) = after_open.find(']') else {
                break;
            };
            let tag = &after_open[..close_idx];
            if let Some(ts) = parse_lrc_timestamp(tag.trim()) {
                timestamps.push(ts);
                rest = after_open[close_idx + 1..].trim_start();
            } else {
                // Non-timestamp metadata tag like `[ar:Artist]`
                break;
            }
        }

        if timestamps.is_empty() {
            continue;
        }

        let text = rest.trim().to_string();
        for ts in timestamps {
            entries.push(LyricLine {
                start_time_ms: Some(ts),
                text: text.clone(),
            });
        }
    }

    if offset_ms != 0 {
        for line in &mut entries {
            if let Some(ms) = line.start_time_ms {
                line.start_time_ms = Some((ms - offset_ms).max(0));
            }
        }
    }

    normalize_synced_lines(entries)
}

/// Parses plain (unsynced) lyrics text into [`LyricLine`] entries preserving stanza breaks.
pub fn parse_plain_lyrics(plain: &str) -> Vec<LyricLine> {
    normalize_unsynced_lines(plain.lines().map(str::to_string))
}

fn parse_lrclib_record(track_uri: &str, record: &LrclibRecord) -> Option<TrackLyrics> {
    if let Some(synced) = record.synced_lyrics.as_deref() {
        let lines = parse_lrc(synced);
        if lines.iter().any(|l| !l.text.trim().is_empty()) {
            return Some(TrackLyrics {
                track_uri: track_uri.to_string(),
                sync_type: LyricsSyncType::Synced,
                lines,
                source: Some(LyricsSource::Lrclib),
                provider: Some("LRCLIB".to_string()),
                language: None,
                is_rtl: false,
                cached: false,
            });
        }
    }

    if let Some(plain) = record.plain_lyrics.as_deref() {
        let lines = parse_plain_lyrics(plain);
        if lines.iter().any(|l| !l.text.trim().is_empty()) {
            return Some(TrackLyrics {
                track_uri: track_uri.to_string(),
                sync_type: LyricsSyncType::Unsynced,
                lines,
                source: Some(LyricsSource::Lrclib),
                provider: Some("LRCLIB".to_string()),
                language: None,
                is_rtl: false,
                cached: false,
            });
        }
    }

    if record.instrumental == Some(true) {
        return Some(TrackLyrics {
            track_uri: track_uri.to_string(),
            sync_type: LyricsSyncType::Instrumental,
            lines: Vec::new(),
            source: Some(LyricsSource::Lrclib),
            provider: Some("LRCLIB".to_string()),
            language: None,
            is_rtl: false,
            cached: false,
        });
    }

    None
}

/// Strips common Spotify edition suffixes (`- Remastered 2011`, `(feat. ...)`) for search fallback.
fn simplify_track_title(title: &str) -> String {
    let mut s = title.trim();
    if let Some((head, tail)) = s.split_once(" - ") {
        let lower = tail.to_ascii_lowercase();
        if lower.contains("remaster")
            || lower.contains("radio edit")
            || lower.contains("single version")
            || lower.contains("album version")
            || lower.contains("bonus track")
            || lower.contains("deluxe")
        {
            s = head.trim();
        }
    }
    for (open, close) in [('(', ')'), ('[', ']')] {
        if let Some(start) = s.rfind(open)
            && s.ends_with(close)
        {
            let inner = s[start + 1..s.len() - 1].to_ascii_lowercase();
            if inner.starts_with("feat")
                || inner.starts_with("ft.")
                || inner.contains("remaster")
                || inner.contains("with ")
            {
                s = s[..start].trim();
            }
        }
    }
    s.to_string()
}

fn normalize_match_text(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn select_best_lrclib_match<'a>(
    records: &'a [LrclibRecord],
    query: &LyricsQuery,
) -> Option<&'a LrclibRecord> {
    let target_duration_secs = query
        .duration_ms
        .filter(|&ms| ms > 0)
        .map(|ms| ms as f64 / 1000.0);
    let target_title = query
        .track_name
        .as_deref()
        .map(|t| normalize_match_text(&simplify_track_title(t)))
        .filter(|s| !s.is_empty());
    let target_artist = query
        .artist_name
        .as_deref()
        .map(normalize_match_text)
        .filter(|s| !s.is_empty());

    let mut best: Option<(&LrclibRecord, i64)> = None;

    for rec in records {
        let has_synced = rec
            .synced_lyrics
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let has_plain = rec
            .plain_lyrics
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let is_instrumental = rec.instrumental == Some(true);
        if !has_synced && !has_plain && !is_instrumental {
            continue;
        }

        // Reject wildly mismatched durations when both are known.
        let duration_penalty = match (target_duration_secs, rec.duration) {
            (Some(target), Some(actual)) if actual > 0.0 => {
                let diff = (target - actual).abs();
                if diff > LRCLIB_DURATION_TOLERANCE_SECS {
                    continue;
                }
                (diff * 10.0) as i64
            }
            _ => 25,
        };

        // Ensure candidate loosely matches artist if provided.
        if let (Some(want_artist), Some(rec_artist)) =
            (target_artist.as_deref(), rec.artist_name.as_deref())
        {
            let got = normalize_match_text(rec_artist);
            if !got.is_empty() && !got.contains(want_artist) && !want_artist.contains(&got) {
                continue;
            }
        }

        let mut score: i64 = if has_synced {
            300
        } else if has_plain {
            150
        } else {
            50
        };

        if let (Some(want_title), Some(rec_title)) =
            (target_title.as_deref(), rec.track_name.as_deref())
        {
            let got = normalize_match_text(&simplify_track_title(rec_title));
            if got == want_title {
                score += 100;
            } else if got.contains(want_title) || want_title.contains(&got) {
                score += 40;
            }
        }

        score -= duration_penalty;

        if best.is_none_or(|(_, best_score)| score > best_score) {
            best = Some((rec, score));
        }
    }

    best.map(|(rec, _)| rec)
}

// ---------------------------------------------------------------------------
// Network fetchers
// ---------------------------------------------------------------------------

enum FetchOutcome {
    Found(TrackLyrics),
    NotFound,
    Failed(String),
}

async fn fetch_spotify_color_lyrics(
    session: &Session,
    track_uri: &str,
    track_id: &str,
) -> FetchOutcome {
    let base_url = match session.spclient().base_url().await {
        Ok(url) => url,
        Err(e) => return FetchOutcome::Failed(format!("spclient access point error: {e}")),
    };
    let url = format!(
        "{base_url}/color-lyrics/v2/track/{track_id}?format=json&vocalRemoval=false&market=from_token"
    );

    let token = match session.login5().auth_token().await {
        Ok(t) => t,
        Err(e) => return FetchOutcome::Failed(format!("login5 auth token error: {e}")),
    };
    let auth_header =
        match HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token)) {
            Ok(v) => v,
            Err(e) => return FetchOutcome::Failed(format!("invalid auth header: {e}")),
        };

    let mut builder = Request::builder()
        .method(Method::GET)
        .uri(&url)
        .header(ACCEPT, HeaderValue::from_static("application/json"))
        .header(APP_PLATFORM_HEADER, HeaderValue::from_static("WebPlayer"))
        .header(AUTHORIZATION, auth_header);

    if let Ok(client_token) = session.spclient().client_token().await
        && let Ok(val) = HeaderValue::from_str(&client_token)
    {
        builder = builder.header(CLIENT_TOKEN, val);
    }

    let request = match builder.body(Bytes::new()) {
        Ok(req) => req,
        Err(e) => return FetchOutcome::Failed(format!("failed to build lyrics request: {e}")),
    };

    let raw = match tokio::time::timeout(
        SPOTIFY_LYRICS_TIMEOUT,
        session.http_client().request_body(request),
    )
    .await
    {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(err)) => return classify_spotify_lyrics_error(err),
        Err(_) => return FetchOutcome::Failed("Spotify lyrics request timed out".to_string()),
    };

    if raw.is_empty() {
        return FetchOutcome::NotFound;
    }

    match parse_spotify_color_lyrics(track_uri, &raw) {
        Ok(lyrics) if lyrics.has_content() => FetchOutcome::Found(lyrics),
        Ok(_) => FetchOutcome::NotFound,
        Err(e) => FetchOutcome::Failed(e.to_string()),
    }
}

fn classify_spotify_lyrics_error(err: LibrespotError) -> FetchOutcome {
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if matches!(err.kind, ErrorKind::NotFound)
        || lower.contains("404")
        || lower.contains("not found")
    {
        return FetchOutcome::NotFound;
    }
    FetchOutcome::Failed(msg)
}

async fn fetch_lrclib_lyrics(client: &reqwest::Client, query: &LyricsQuery) -> FetchOutcome {
    let Some(track_name) = query
        .track_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return FetchOutcome::NotFound;
    };
    let Some(artist_name) = query
        .artist_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return FetchOutcome::NotFound;
    };

    // 1. Exact lookup via `/api/get`
    let mut params: Vec<(&str, String)> = vec![
        ("track_name", track_name.to_string()),
        ("artist_name", artist_name.to_string()),
    ];
    if let Some(album) = query
        .album_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        params.push(("album_name", album.to_string()));
    }
    if let Some(duration_ms) = query.duration_ms.filter(|&ms| ms > 0) {
        let secs = ((duration_ms as f64) / 1000.0).round() as i64;
        if secs > 0 {
            params.push(("duration", secs.to_string()));
        }
    }

    let get_resp = client
        .get(format!("{LRCLIB_BASE_URL}/get"))
        .query(&params)
        .send()
        .await;

    match get_resp {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(bytes) = resp.bytes().await
                && let Ok(record) = serde_json::from_slice::<LrclibRecord>(&bytes)
                && let Some(parsed) = parse_lrclib_record(&query.track_uri, &record)
            {
                return FetchOutcome::Found(parsed);
            }
        }
        Ok(resp) if resp.status().as_u16() == 404 => {
            // Fall through to `/api/search` for remaster/edition tolerance.
        }
        Ok(resp) => {
            return FetchOutcome::Failed(format!("LRCLIB returned HTTP {}", resp.status()));
        }
        Err(e) => {
            return FetchOutcome::Failed(format!("LRCLIB request failed: {e}"));
        }
    }

    // 2. Broader search via `/api/search` with simplified title (e.g. without "- Remastered")
    let search_title = simplify_track_title(track_name);
    let search_resp = client
        .get(format!("{LRCLIB_BASE_URL}/search"))
        .query(&[
            ("track_name", search_title.as_str()),
            ("artist_name", artist_name),
        ])
        .send()
        .await;

    match search_resp {
        Ok(resp) if resp.status().is_success() => {
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) => return FetchOutcome::Failed(format!("LRCLIB body error: {e}")),
            };
            let records: Vec<LrclibRecord> = match serde_json::from_slice(&bytes) {
                Ok(r) => r,
                Err(e) => return FetchOutcome::Failed(format!("LRCLIB decode error: {e}")),
            };
            if let Some(best) = select_best_lrclib_match(&records, query)
                && let Some(parsed) = parse_lrclib_record(&query.track_uri, best)
            {
                return FetchOutcome::Found(parsed);
            }
            FetchOutcome::NotFound
        }
        Ok(resp) if resp.status().as_u16() == 404 => FetchOutcome::NotFound,
        Ok(resp) => FetchOutcome::Failed(format!("LRCLIB search HTTP {}", resp.status())),
        Err(e) => FetchOutcome::Failed(format!("LRCLIB search failed: {e}")),
    }
}

/// Fetches lyrics for a track using Spotify `color-lyrics` first and LRCLIB as fallback.
///
/// If Spotify returns unsynced lyrics, we also check LRCLIB so synced lyrics can upgrade
/// the experience when available, falling back to Spotify's unsynced text otherwise.
pub async fn fetch_track_lyrics(
    session: Option<&Session>,
    http_client: &reqwest::Client,
    query: &LyricsQuery,
) -> Result<TrackLyrics> {
    let Some(track_id) = track_id_from_uri(&query.track_uri) else {
        // Non-track URIs (episodes, local files, etc.) have no lyrics.
        return Ok(TrackLyrics::empty(&query.track_uri));
    };

    let mut spotify_unsynced: Option<TrackLyrics> = None;
    let mut had_definitive_not_found = false;
    let mut last_error: Option<String> = None;

    if let Some(sess) = session
        && !sess.is_invalid()
    {
        match fetch_spotify_color_lyrics(sess, &query.track_uri, track_id).await {
            FetchOutcome::Found(lyrics) if lyrics.sync_type == LyricsSyncType::Synced => {
                return Ok(lyrics);
            }
            FetchOutcome::Found(lyrics) => {
                spotify_unsynced = Some(lyrics);
            }
            FetchOutcome::NotFound => {
                had_definitive_not_found = true;
            }
            FetchOutcome::Failed(err) => {
                last_error = Some(err);
            }
        }
    }

    match fetch_lrclib_lyrics(http_client, query).await {
        FetchOutcome::Found(lyrics) => {
            if lyrics.sync_type == LyricsSyncType::Synced {
                return Ok(lyrics);
            }
            // Prefer Spotify's unsynced lyrics when we already have them; otherwise use LRCLIB.
            if let Some(sp) = spotify_unsynced {
                return Ok(sp);
            }
            return Ok(lyrics);
        }
        FetchOutcome::NotFound => {
            had_definitive_not_found = true;
        }
        FetchOutcome::Failed(err) => {
            if last_error.is_none() {
                last_error = Some(err);
            }
        }
    }

    if let Some(sp) = spotify_unsynced {
        return Ok(sp);
    }

    if had_definitive_not_found {
        return Ok(TrackLyrics::empty(&query.track_uri));
    }

    Err(anyhow!(
        "{}",
        last_error.unwrap_or_else(|| "Unable to fetch lyrics".to_string())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_valid_spotify_track_ids_only() {
        assert_eq!(
            track_id_from_uri("spotify:track:4cOdK2wGLETKBW3PvgPWqT"),
            Some("4cOdK2wGLETKBW3PvgPWqT")
        );
        assert_eq!(
            track_id_from_uri("spotify:episode:4cOdK2wGLETKBW3PvgPWqT"),
            None
        );
        assert_eq!(track_id_from_uri("spotify:track:short"), None);
        assert_eq!(track_id_from_uri("spotify:local:a:b:c:123"), None);
    }

    #[test]
    fn parses_spotify_synced_color_lyrics() {
        let json = br#"{
            "lyrics": {
                "syncType": "LINE_SYNCED",
                "lines": [
                    { "startTimeMs": "0", "words": "" },
                    { "startTimeMs": "12340", "words": "First line" },
                    { "startTimeMs": "18500", "words": "" },
                    { "startTimeMs": "24000", "words": "Second line" },
                    { "startTimeMs": "30000", "words": "" }
                ],
                "provider": "Musixmatch",
                "providerDisplayName": "Musixmatch",
                "language": "en",
                "isRtlLanguage": false
            }
        }"#;

        let parsed = parse_spotify_color_lyrics("spotify:track:4cOdK2wGLETKBW3PvgPWqT", json)
            .expect("valid json");
        assert_eq!(parsed.sync_type, LyricsSyncType::Synced);
        assert_eq!(parsed.source, Some(LyricsSource::Spotify));
        assert_eq!(parsed.provider.as_deref(), Some("Musixmatch"));
        assert_eq!(parsed.language.as_deref(), Some("en"));
        assert!(!parsed.is_rtl);
        assert_eq!(
            parsed.lines,
            vec![
                LyricLine {
                    start_time_ms: Some(12340),
                    text: "First line".to_string(),
                },
                LyricLine {
                    start_time_ms: Some(18500),
                    text: String::new(),
                },
                LyricLine {
                    start_time_ms: Some(24000),
                    text: "Second line".to_string(),
                },
            ]
        );
    }

    #[test]
    fn parses_spotify_unsynced_color_lyrics_and_collapses_blanks() {
        let json = br#"{
            "lyrics": {
                "syncType": "UNSYNCED",
                "lines": [
                    { "startTimeMs": "0", "words": "" },
                    { "startTimeMs": "0", "words": "Verse line 1" },
                    { "startTimeMs": "0", "words": "Verse line 2" },
                    { "startTimeMs": "0", "words": "" },
                    { "startTimeMs": "0", "words": "   " },
                    { "startTimeMs": "0", "words": "Chorus line 1" }
                ],
                "providerDisplayName": "Musixmatch"
            }
        }"#;

        let parsed = parse_spotify_color_lyrics("spotify:track:4cOdK2wGLETKBW3PvgPWqT", json)
            .expect("valid json");
        assert_eq!(parsed.sync_type, LyricsSyncType::Unsynced);
        assert_eq!(
            parsed.lines,
            vec![
                LyricLine {
                    start_time_ms: None,
                    text: "Verse line 1".to_string(),
                },
                LyricLine {
                    start_time_ms: None,
                    text: "Verse line 2".to_string(),
                },
                LyricLine {
                    start_time_ms: None,
                    text: String::new(),
                },
                LyricLine {
                    start_time_ms: None,
                    text: "Chorus line 1".to_string(),
                },
            ]
        );
    }

    #[test]
    fn parses_lrc_timestamps_multi_tags_and_offset() {
        let lrc = "\
[ar:Demo Artist]
[ti:Demo Track]
[offset:500]
[00:10.50]First line
[00:20.125][01:05.00]Repeated chorus
[00:35.00]
[00:45]Bridge line
";
        let lines = parse_lrc(lrc);
        assert_eq!(
            lines,
            vec![
                LyricLine {
                    start_time_ms: Some(10_000),
                    text: "First line".to_string(),
                },
                LyricLine {
                    start_time_ms: Some(19_625),
                    text: "Repeated chorus".to_string(),
                },
                LyricLine {
                    start_time_ms: Some(34_500),
                    text: String::new(),
                },
                LyricLine {
                    start_time_ms: Some(44_500),
                    text: "Bridge line".to_string(),
                },
                LyricLine {
                    start_time_ms: Some(64_500),
                    text: "Repeated chorus".to_string(),
                },
            ]
        );
    }

    #[test]
    fn simplifies_remaster_and_feat_titles() {
        assert_eq!(
            simplify_track_title("Dreams - 2004 Remaster"),
            "Dreams"
        );
        assert_eq!(
            simplify_track_title("Starboy (feat. Daft Punk)"),
            "Starboy"
        );
        assert_eq!(
            simplify_track_title("Midnight City"),
            "Midnight City"
        );
    }

    #[test]
    fn selects_best_lrclib_match_preferring_synced_within_duration() {
        let query = LyricsQuery {
            track_uri: "spotify:track:4cOdK2wGLETKBW3PvgPWqT".to_string(),
            track_name: Some("Midnight City".to_string()),
            artist_name: Some("M83".to_string()),
            album_name: None,
            duration_ms: Some(243_000),
        };
        let records = vec![
            LrclibRecord {
                track_name: Some("Midnight City".to_string()),
                artist_name: Some("M83".to_string()),
                duration: Some(244.0),
                instrumental: Some(false),
                plain_lyrics: Some("Waiting in a car".to_string()),
                synced_lyrics: None,
            },
            LrclibRecord {
                track_name: Some("Midnight City".to_string()),
                artist_name: Some("M83".to_string()),
                duration: Some(243.0),
                instrumental: Some(false),
                plain_lyrics: Some("Waiting in a car".to_string()),
                synced_lyrics: Some("[00:25.00] Waiting in a car".to_string()),
            },
            LrclibRecord {
                track_name: Some("Midnight City (Remix)".to_string()),
                artist_name: Some("M83".to_string()),
                duration: Some(360.0),
                instrumental: Some(false),
                plain_lyrics: None,
                synced_lyrics: Some("[00:10.00] Remix".to_string()),
            },
        ];

        let best = select_best_lrclib_match(&records, &query).expect("should match");
        assert!(best.synced_lyrics.is_some());
        assert_eq!(best.duration, Some(243.0));
    }

    #[tokio::test]
    async fn cache_returns_hits_marked_cached() {
        let cache = LyricsCache::new();
        let lyrics = TrackLyrics {
            track_uri: "spotify:track:4cOdK2wGLETKBW3PvgPWqT".to_string(),
            sync_type: LyricsSyncType::Synced,
            lines: vec![LyricLine {
                start_time_ms: Some(1_000),
                text: "Hello".to_string(),
            }],
            source: Some(LyricsSource::Spotify),
            provider: Some("Musixmatch".to_string()),
            language: Some("en".to_string()),
            is_rtl: false,
            cached: false,
        };
        cache.put(lyrics).await;

        let hit = cache
            .get("spotify:track:4cOdK2wGLETKBW3PvgPWqT")
            .await
            .expect("cache hit");
        assert!(hit.cached);
        assert_eq!(hit.lines.len(), 1);
    }
}
