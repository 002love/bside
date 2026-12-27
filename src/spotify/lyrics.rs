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
use serde_json::Value;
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

/// A part of a line with its own timing: a word, or a piece of one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricSyllable {
    pub start_time_ms: i64,
    /// `None` when the source does not say; it then lasts until the next one starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time_ms: Option<i64>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricLine {
    /// Start time in milliseconds for synced lines, or `None` for unsynced lines.
    pub start_time_ms: Option<i64>,
    /// When the line is over, if the source knows. Always after the start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time_ms: Option<i64>,
    pub text: String,
    /// Timing inside the line, empty when there is none. The texts joined together are exactly
    /// `text`, so the web page can print them one after another.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub syllables: Vec<LyricSyllable>,
}

impl LyricLine {
    /// A line without an end or any timing inside it.
    pub fn new(start_time_ms: Option<i64>, text: impl Into<String>) -> Self {
        Self {
            start_time_ms,
            end_time_ms: None,
            text: text.into(),
            syllables: Vec::new(),
        }
    }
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

impl LyricsQuery {
    pub fn for_track(track: &super::PlayerTrack) -> Self {
        let non_empty = |s: &str| (!s.trim().is_empty()).then(|| s.trim().to_string());
        Self {
            track_uri: track.uri.clone(),
            track_name: non_empty(&track.name),
            artist_name: track
                .artists
                .first()
                .and_then(|a| non_empty(&a.name))
                .or_else(|| non_empty(&track.all_artists)),
            album_name: track.album.as_ref().and_then(|a| non_empty(&a.name)),
            duration_ms: (track.duration_ms > 0).then_some(track.duration_ms),
        }
    }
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
            let entry = guard.get(track_uri)?;
            if now < entry.expires_at {
                let mut hit = entry.lyrics.clone();
                hit.cached = true;
                return Some(hit);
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
    // Raw, because the shape of these two is known from other clients only: whatever they turn
    // out to hold must never cost us the line.
    #[serde(default)]
    end_time_ms: Value,
    #[serde(default)]
    syllables: Value,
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

/// Reads a whole number that Spotify sends as `"18870"` or `18870`.
fn json_i64(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str()?.trim().parse().ok())
}

fn non_empty_trimmed(opt: Option<String>) -> Option<String> {
    opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// An end that is not after the start says nothing. Spotify sends 0 when it does not know.
fn end_after(start_ms: i64, end_ms: Option<i64>) -> Option<i64> {
    end_ms.filter(|&end_ms| end_ms > start_ms)
}

/// Turns the timed pieces of a line into its syllables, trimmed like the line itself. `None` if
/// they do not spell exactly `text`, or if their times go backwards or start before the line.
fn fit_syllables(
    line_start_ms: i64,
    text: &str,
    pieces: impl IntoIterator<Item = LyricSyllable>,
) -> Option<Vec<LyricSyllable>> {
    let mut out: Vec<LyricSyllable> = Vec::new();
    let mut earliest_ms = line_start_ms;
    for mut piece in pieces {
        if piece.start_time_ms < earliest_ms {
            return None;
        }
        earliest_ms = piece.start_time_ms;

        let is_blank = piece.text.trim().is_empty();
        match out.last_mut() {
            // A blank piece is the pause after a word, so the word ends where it starts.
            Some(word) if is_blank => {
                word.text.push_str(&piece.text);
                if word.end_time_ms.is_none() {
                    word.end_time_ms = end_after(word.start_time_ms, Some(piece.start_time_ms));
                }
                continue;
            }
            None if is_blank => continue,
            None => piece.text = piece.text.trim_start().to_string(),
            Some(_) => {}
        }
        piece.end_time_ms = end_after(piece.start_time_ms, piece.end_time_ms);
        out.push(piece);
    }
    if let Some(last) = out.last_mut() {
        last.text.truncate(last.text.trim_end().len());
    }

    let spelled: String = out.iter().map(|s| s.text.as_str()).collect();
    (spelled == text).then_some(out)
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
    let mut out: Vec<LyricLine> = Vec::with_capacity(lines.len());
    let mut prev_empty = false;
    for line in lines {
        let is_empty = line.text.trim().is_empty();
        if is_empty && prev_empty {
            // The break goes on until the last marker is over.
            if let Some(marker) = out.last_mut() {
                marker.end_time_ms = line.end_time_ms;
            }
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
                out.push(LyricLine::new(None, ""));
                prev_blank = true;
            }
        } else {
            out.push(LyricLine::new(None, text));
            prev_blank = false;
        }
    }
    while out.last().is_some_and(|l| l.text.is_empty()) {
        out.pop();
    }
    out
}

fn is_rtl_char(c: char) -> bool {
    matches!(
        c,
        // Hebrew, Arabic, Syriac, Thaana, NKo and their neighbours
        '\u{0590}'..='\u{08FF}'
        // Hebrew and Arabic presentation forms
        | '\u{FB1D}'..='\u{FDFF}'
        | '\u{FE70}'..='\u{FEFF}'
        // The blocks Unicode sets aside for more right-to-left scripts, such as Adlam
        | '\u{10800}'..='\u{10FFF}'
        | '\u{1E800}'..='\u{1EFFF}'
    )
}

/// Whether most letters belong to a right-to-left script. LRCLIB never says which way its
/// lyrics run.
fn is_mostly_rtl(lines: &[LyricLine]) -> bool {
    let (mut rtl, mut letters) = (0usize, 0usize);
    for c in lines.iter().flat_map(|line| line.text.chars()) {
        if c.is_alphabetic() {
            letters += 1;
            rtl += usize::from(is_rtl_char(c));
        }
    }
    rtl * 2 > letters
}

/// Cuts `text` into pieces of `counts` characters, each as long as `char_len` says. `None` if the
/// counts do not add up to the whole text or would cut a character in half.
fn cut_by_counts<'a>(
    text: &'a str,
    counts: &[usize],
    char_len: fn(char) -> usize,
) -> Option<Vec<&'a str>> {
    let mut rest = text;
    let mut pieces = Vec::with_capacity(counts.len());
    for &count in counts {
        let mut missing = count;
        let mut end = 0;
        for c in rest.chars() {
            if missing == 0 {
                break;
            }
            missing = missing.checked_sub(char_len(c))?;
            end += c.len_utf8();
        }
        if missing > 0 {
            return None;
        }
        let (piece, tail) = rest.split_at(end);
        pieces.push(piece);
        rest = tail;
    }
    rest.is_empty().then_some(pieces)
}

/// Reads the `syllables` of a Spotify line. They say how many characters of `words` each one
/// covers (`numChars`); some clients describe the text itself instead. `None` if there are none
/// or they do not fit the line.
fn parse_spotify_syllables(
    line_start_ms: i64,
    words: &str,
    raw: &Value,
) -> Option<Vec<LyricSyllable>> {
    let raw = raw.as_array()?;
    let counts: Option<Vec<usize>> = raw
        .iter()
        .map(|s| usize::try_from(json_i64(&s["numChars"])?).ok())
        .collect();
    // Nobody documents what counts as a character, so take the reading that adds up.
    let texts = counts
        .and_then(|counts| {
            cut_by_counts(words, &counts, |_| 1)
                .or_else(|| cut_by_counts(words, &counts, char::len_utf16))
        })
        .or_else(|| {
            raw.iter()
                .map(|s| s["text"].as_str().or_else(|| s["words"].as_str()))
                .collect()
        })?;
    let pieces = raw
        .iter()
        .zip(texts)
        .map(|(s, text)| {
            Some(LyricSyllable {
                start_time_ms: json_i64(&s["startTimeMs"])?,
                end_time_ms: json_i64(&s["endTimeMs"]),
                text: text.to_string(),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    fit_syllables(line_start_ms, words.trim(), pieces)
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
                Some(LyricLine {
                    start_time_ms: Some(ms),
                    end_time_ms: end_after(ms, json_i64(&line.end_time_ms)),
                    text: line.words.trim().to_string(),
                    syllables: parse_spotify_syllables(ms, &line.words, &line.syllables)
                        .unwrap_or_default(),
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

    let is_rtl = payload.is_rtl_language || is_mostly_rtl(&lines);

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
        is_rtl,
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

/// Reads what follows a `<`: the time of a word tag (`None` for a broken one) and the text after
/// it. `None` if this is no tag at all, as in "I <3 you".
fn read_word_tag(after_open: &str) -> Option<(Option<i64>, &str)> {
    if let Some((inner, rest)) = after_open.split_once('>') {
        let inner = inner.trim();
        let time = parse_lrc_timestamp(inner);
        // `<00:1x.00>` was meant as a time too.
        let looks_like_time = inner.contains(':')
            && inner.starts_with(|c: char| c.is_ascii_digit())
            && inner.ends_with(|c: char| c.is_ascii_digit())
            && !inner.contains(|c: char| c == '<' || c.is_whitespace());
        if time.is_some() || looks_like_time {
            return Some((time, rest));
        }
    }
    // `<00:12.00 When`: the bracket is missing, so only the numbers may go.
    let rest = after_open.trim_start_matches(|c: char| c.is_ascii_digit() || c == ':' || c == '.');
    let numbers = &after_open[..after_open.len() - rest.len()];
    (numbers.contains(':') && numbers.starts_with(|c: char| c.is_ascii_digit()))
        .then(|| (None, rest.strip_prefix('>').unwrap_or(rest)))
}

/// Takes the word tags of enhanced LRC (`<00:12.00> When <00:12.40> the`) out of a line. Returns
/// its text and the pieces between the tags, where one without a time comes before the first tag.
/// There are no pieces if the line has no tags or a broken one.
fn split_word_tags(line: &str) -> (String, Vec<(Option<i64>, String)>) {
    let mut raw = vec![(None, String::new())];
    let mut is_broken = false;
    let mut rest = line;
    while let Some((before, after_open)) = rest.split_once('<') {
        let piece = &mut raw.last_mut().expect("never empty").1;
        piece.push_str(before);
        if let Some((time, tail)) = read_word_tag(after_open) {
            is_broken |= time.is_none();
            raw.push((time, String::new()));
            rest = tail;
        } else {
            piece.push('<');
            rest = after_open;
        }
    }
    raw.last_mut().expect("never empty").1.push_str(rest);
    if raw.len() == 1 {
        return (line.trim().to_string(), Vec::new());
    }

    // Tags mostly have spaces on both sides. Keep one, at the end of the word before the tag.
    let mut text = String::new();
    let mut pieces: Vec<(Option<i64>, String)> = Vec::with_capacity(raw.len());
    for (time, raw_piece) in raw {
        let piece = raw_piece.trim_start();
        if piece.len() < raw_piece.len()
            && !text.is_empty()
            && !text.ends_with(char::is_whitespace)
            && let Some((_, before)) = pieces.last_mut()
        {
            text.push(' ');
            before.push(' ');
        }
        text.push_str(piece);
        pieces.push((time, piece.to_string()));
    }
    if is_broken {
        pieces.clear();
    }
    (text.trim().to_string(), pieces)
}

/// Gives a line that starts at `start_ms` the word times of [`split_word_tags`], if they fit.
fn time_lrc_line(start_ms: i64, text: &str, pieces: &[(Option<i64>, String)]) -> LyricLine {
    let mut line = LyricLine::new(Some(start_ms), text);
    let timed = pieces.iter().map(|(time, piece)| LyricSyllable {
        start_time_ms: time.unwrap_or(start_ms),
        end_time_ms: None,
        text: piece.clone(),
    });
    if let Some(syllables) = fit_syllables(start_ms, text, timed) {
        line.syllables = syllables;
        // A last tag without text says when the line is over.
        line.end_time_ms = pieces
            .last()
            .filter(|(_, piece)| piece.trim().is_empty())
            .and_then(|(time, _)| end_after(start_ms, *time));
    }
    line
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

        let (text, pieces) = split_word_tags(rest);
        // Word times count from the start of the song, so when a line is repeated they belong
        // to one of its timestamps only.
        let timed_ts = pieces.iter().find_map(|(time, _)| *time).and_then(|first| {
            timestamps
                .iter()
                .copied()
                .min_by_key(|ts| (ts - first).abs())
        });
        for ts in timestamps {
            entries.push(if timed_ts == Some(ts) {
                time_lrc_line(ts, &text, &pieces)
            } else {
                LyricLine::new(Some(ts), text.clone())
            });
        }
    }

    if offset_ms != 0 {
        let shift = |ms: i64| (ms - offset_ms).max(0);
        for line in &mut entries {
            if let Some(ms) = line.start_time_ms {
                line.start_time_ms = Some(shift(ms));
                line.end_time_ms = end_after(shift(ms), line.end_time_ms.map(shift));
            }
            for syllable in &mut line.syllables {
                syllable.start_time_ms = shift(syllable.start_time_ms);
                syllable.end_time_ms =
                    end_after(syllable.start_time_ms, syllable.end_time_ms.map(shift));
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
                is_rtl: is_mostly_rtl(&lines),
                lines,
                source: Some(LyricsSource::Lrclib),
                provider: Some("LRCLIB".to_string()),
                language: None,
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
                is_rtl: is_mostly_rtl(&lines),
                lines,
                source: Some(LyricsSource::Lrclib),
                provider: Some("LRCLIB".to_string()),
                language: None,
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

/// Reads something from the services of Spotify's own apps, asking the way its web player does.
pub(super) async fn get_like_web_player(
    session: &Session,
    path: &str,
    timeout: Duration,
) -> std::result::Result<Bytes, LibrespotError> {
    let base_url = session.spclient().base_url().await?;
    let token = session.login5().auth_token().await?;
    let mut builder = Request::builder()
        .method(Method::GET)
        .uri(format!("{base_url}{path}"))
        .header(ACCEPT, HeaderValue::from_static("application/json"))
        .header(APP_PLATFORM_HEADER, HeaderValue::from_static("WebPlayer"))
        .header(
            AUTHORIZATION,
            format!("{} {}", token.token_type, token.access_token),
        );
    if let Ok(client_token) = session.spclient().client_token().await
        && let Ok(val) = HeaderValue::from_str(&client_token)
    {
        builder = builder.header(CLIENT_TOKEN, val);
    }
    let request = builder
        .body(Bytes::new())
        .map_err(LibrespotError::invalid_argument)?;
    tokio::time::timeout(timeout, session.http_client().request_body(request))
        .await
        .map_err(|_| LibrespotError::deadline_exceeded("Spotify did not answer in time"))?
}

async fn fetch_spotify_color_lyrics(
    session: &Session,
    track_uri: &str,
    track_id: &str,
) -> FetchOutcome {
    let path = format!(
        "/color-lyrics/v2/track/{track_id}?format=json&vocalRemoval=false&market=from_token"
    );
    let raw = match get_like_web_player(session, &path, SPOTIFY_LYRICS_TIMEOUT).await {
        Ok(bytes) => bytes,
        Err(err) => return classify_spotify_lyrics_error(err),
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
    use serde_json::json;

    use super::*;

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
                LyricLine::new(Some(12340), "First line"),
                LyricLine::new(Some(18500), ""),
                LyricLine::new(Some(24000), "Second line"),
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
                LyricLine::new(None, "Verse line 1"),
                LyricLine::new(None, "Verse line 2"),
                LyricLine::new(None, ""),
                LyricLine::new(None, "Chorus line 1"),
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
                LyricLine::new(Some(10_000), "First line"),
                LyricLine::new(Some(19_625), "Repeated chorus"),
                LyricLine::new(Some(34_500), ""),
                LyricLine::new(Some(44_500), "Bridge line"),
                LyricLine::new(Some(64_500), "Repeated chorus"),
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

    const TRACK: &str = "spotify:track:4cOdK2wGLETKBW3PvgPWqT";

    fn syllable(start_time_ms: i64, end_time_ms: Option<i64>, text: &str) -> LyricSyllable {
        LyricSyllable {
            start_time_ms,
            end_time_ms,
            text: text.to_string(),
        }
    }

    /// Runs one line through the Spotify parser, with whatever `syllables` holds.
    fn spotify_line(words: &str, syllables: serde_json::Value) -> LyricLine {
        let body = json!({ "lyrics": { "syncType": "SYLLABLE_SYNCED", "lines": [
            { "startTimeMs": "1000", "words": words, "syllables": syllables, "endTimeMs": "9000" }
        ] } });
        let mut parsed =
            parse_spotify_color_lyrics(TRACK, body.to_string().as_bytes()).expect("valid json");
        assert_eq!(parsed.lines.len(), 1);
        parsed.lines.remove(0)
    }

    fn assert_spelled_out(line: &LyricLine) {
        let joined: String = line.syllables.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(joined, line.text);
    }

    #[test]
    fn spotify_syllables_take_their_text_from_the_line() {
        let line = spotify_line(
            "Hello darkness",
            json!([
                { "startTimeMs": "1000", "endTimeMs": "1500", "numChars": "3" },
                { "startTimeMs": 1500, "endTimeMs": 1900, "numChars": 3 },
                { "startTimeMs": "2100", "endTimeMs": "0", "numChars": 8 }
            ]),
        );
        assert_eq!(line.text, "Hello darkness");
        assert_eq!(line.start_time_ms, Some(1000));
        assert_eq!(line.end_time_ms, Some(9000));
        assert_eq!(
            line.syllables,
            vec![
                syllable(1000, Some(1500), "Hel"),
                syllable(1500, Some(1900), "lo "),
                syllable(2100, None, "darkness"),
            ]
        );
    }

    #[test]
    fn spotify_syllables_may_carry_their_own_text() {
        for field in ["text", "words"] {
            let line = spotify_line(
                "my old friend",
                json!([
                    { "startTimeMs": "1000", "endTimeMs": "1100", field: "my " },
                    { "startTimeMs": "1100", "endTimeMs": "1600", field: "old " },
                    { "startTimeMs": "1600", "endTimeMs": "2200", field: "friend" }
                ]),
            );
            assert_eq!(
                line.syllables,
                vec![
                    syllable(1000, Some(1100), "my "),
                    syllable(1100, Some(1600), "old "),
                    syllable(1600, Some(2200), "friend"),
                ],
                "{field}"
            );
        }
    }

    #[test]
    fn spotify_line_end_is_unknown_when_zero_or_not_after_the_start() {
        let body = json!({ "lyrics": { "syncType": "LINE_SYNCED", "lines": [
            { "startTimeMs": "18870", "words": "Zero", "syllables": [], "endTimeMs": "0" },
            { "startTimeMs": "20000", "words": "Same", "syllables": [], "endTimeMs": "20000" },
            { "startTimeMs": "21000", "words": "Before", "syllables": [], "endTimeMs": "20500" },
            { "startTimeMs": "22000", "words": "Missing" },
            { "startTimeMs": "23000", "words": "Odd", "syllables": null, "endTimeMs": 23500.5 },
            { "startTimeMs": "24000", "words": "Known", "syllables": [], "endTimeMs": "25000" }
        ] } });
        let parsed =
            parse_spotify_color_lyrics(TRACK, body.to_string().as_bytes()).expect("valid json");
        let ends: Vec<_> = parsed.lines.iter().map(|l| l.end_time_ms).collect();
        assert_eq!(ends, vec![None, None, None, None, None, Some(25_000)]);
    }

    #[test]
    fn spotify_syllables_that_do_not_fit_are_dropped_and_the_line_stays() {
        let bad = [
            (
                "too few characters",
                json!([{ "startTimeMs": "1000", "numChars": 5 }]),
            ),
            (
                "too many characters",
                json!([{ "startTimeMs": "1000", "numChars": 12 }]),
            ),
            (
                "endless characters",
                json!([
                    { "startTimeMs": "1000", "numChars": u64::MAX },
                    { "startTimeMs": "1100", "numChars": u64::MAX }
                ]),
            ),
            (
                "negative characters",
                json!([{ "startTimeMs": "1000", "numChars": -11 }]),
            ),
            (
                "no time",
                json!([{ "startTimeMs": "1000", "numChars": 6 }, { "numChars": 5 }]),
            ),
            (
                "times go backwards",
                json!([
                    { "startTimeMs": "2000", "numChars": 6 },
                    { "startTimeMs": "1500", "numChars": 5 }
                ]),
            ),
            (
                "before the line",
                json!([{ "startTimeMs": "999", "numChars": 11 }]),
            ),
            (
                "other text",
                json!([{ "startTimeMs": "1000", "text": "Hello there" }]),
            ),
            ("no text at all", json!([{ "startTimeMs": "1000" }])),
            (
                "not a list",
                json!({ "startTimeMs": "1000", "numChars": 11 }),
            ),
            ("not objects", json!(["Hello ", 5, null])),
        ];
        for (why, syllables) in bad {
            let line = spotify_line("Hello world", syllables);
            assert_eq!(line.syllables, vec![], "{why}");
            assert_eq!(line.text, "Hello world", "{why}");
            assert_eq!(line.end_time_ms, Some(9000), "{why}");
        }
    }

    #[test]
    fn num_chars_may_count_characters_or_utf16_units() {
        // Cyrillic is one unit per character either way, an emoji is one or two.
        let cases = [
            ("Привет мир", [7, 3], ["Привет ", "мир"]),
            ("😀 да 🎉", [2, 4], ["😀 ", "да 🎉"]),
            ("😀 да 🎉", [3, 5], ["😀 ", "да 🎉"]),
        ];
        for (words, counts, texts) in cases {
            let line = spotify_line(
                words,
                json!([
                    { "startTimeMs": "1000", "numChars": counts[0] },
                    { "startTimeMs": "1500", "numChars": counts[1] }
                ]),
            );
            assert_eq!(
                line.syllables,
                vec![
                    syllable(1000, None, texts[0]),
                    syllable(1500, None, texts[1])
                ],
                "{words} {counts:?}"
            );
        }
        // Counts that would cut an emoji in half fit neither way.
        let halved = spotify_line(
            "😀 да 🎉",
            json!([
                { "startTimeMs": "1000", "numChars": 1 },
                { "startTimeMs": "1500", "numChars": 7 }
            ]),
        );
        assert_eq!(halved.syllables, vec![]);
    }

    #[test]
    fn spotify_syllables_are_trimmed_like_their_line() {
        let line = spotify_line(
            "  Hello world ",
            json!([
                { "startTimeMs": "1000", "numChars": 1 },
                { "startTimeMs": "1100", "numChars": 6 },
                { "startTimeMs": "1600", "numChars": 1 },
                { "startTimeMs": "1800", "numChars": 6 }
            ]),
        );
        assert_eq!(line.text, "Hello world");
        // The blank piece in the middle is the pause after "Hello".
        assert_eq!(
            line.syllables,
            vec![
                syllable(1100, Some(1600), "Hello "),
                syllable(1800, None, "world"),
            ]
        );
    }

    #[test]
    fn joined_breaks_end_with_the_last_of_them() {
        let body = json!({ "lyrics": { "syncType": "LINE_SYNCED", "lines": [
            { "startTimeMs": "1000", "words": "One" },
            { "startTimeMs": "2000", "words": "", "endTimeMs": "3000" },
            { "startTimeMs": "3000", "words": "", "endTimeMs": "9000" },
            { "startTimeMs": "9000", "words": "Two" }
        ] } });
        let parsed =
            parse_spotify_color_lyrics(TRACK, body.to_string().as_bytes()).expect("valid json");
        assert_eq!(parsed.lines.len(), 3);
        assert_eq!(parsed.lines[1].start_time_ms, Some(2000));
        assert_eq!(parsed.lines[1].end_time_ms, Some(9000));
    }

    #[test]
    fn json_leaves_out_what_is_not_known() {
        let plain = serde_json::to_value(LyricLine::new(Some(1000), "Hello")).unwrap();
        assert_eq!(plain, json!({ "start_time_ms": 1000, "text": "Hello" }));
        let unsynced = serde_json::to_value(LyricLine::new(None, "Hello")).unwrap();
        assert_eq!(unsynced, json!({ "start_time_ms": null, "text": "Hello" }));

        let full = LyricLine {
            end_time_ms: Some(2000),
            syllables: vec![
                syllable(1000, Some(1400), "Hel"),
                syllable(1400, None, "lo"),
            ],
            ..LyricLine::new(Some(1000), "Hello")
        };
        let value = serde_json::to_value(&full).unwrap();
        assert_eq!(
            value,
            json!({
                "start_time_ms": 1000,
                "end_time_ms": 2000,
                "text": "Hello",
                "syllables": [
                    { "start_time_ms": 1000, "end_time_ms": 1400, "text": "Hel" },
                    { "start_time_ms": 1400, "text": "lo" }
                ]
            })
        );
        assert_eq!(serde_json::from_value::<LyricLine>(value).unwrap(), full);
        assert_eq!(
            serde_json::from_value::<LyricLine>(plain).unwrap(),
            LyricLine::new(Some(1000), "Hello")
        );
    }

    #[test]
    fn lrc_word_tags_become_syllables_and_follow_the_offset() {
        let lines = parse_lrc(
            "\
[00:12.00] <00:12.00> When <00:12.40> the <00:12.80> night <00:13.50>
[00:14.00]<00:14.00>Fal<00:14.30>ling <00:14.70>down
[offset:500]
",
        );
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text, "When the night");
        assert_eq!(lines[0].start_time_ms, Some(11_500));
        assert_eq!(lines[0].end_time_ms, Some(13_000));
        assert_eq!(
            lines[0].syllables,
            vec![
                syllable(11_500, None, "When "),
                syllable(11_900, None, "the "),
                syllable(12_300, Some(13_000), "night"),
            ]
        );
        assert_eq!(lines[1].text, "Falling down");
        assert_eq!(lines[1].end_time_ms, None);
        assert_eq!(
            lines[1].syllables,
            vec![
                syllable(13_500, None, "Fal"),
                syllable(13_800, None, "ling "),
                syllable(14_200, None, "down"),
            ]
        );
    }

    #[test]
    fn lrc_offset_larger_than_the_times_stops_at_zero() {
        let lines = parse_lrc(
            "[offset:1000]\n[00:00.20]<00:00.20>One <00:00.40>two<00:00.90>\n[00:05.00]Three",
        );
        assert_eq!(lines[0].start_time_ms, Some(0));
        assert_eq!(lines[0].end_time_ms, None);
        assert_eq!(
            lines[0].syllables,
            vec![syllable(0, None, "One "), syllable(0, None, "two")]
        );
    }

    #[test]
    fn lrc_words_before_the_first_tag_start_with_the_line() {
        let lines = parse_lrc("[00:12.00]When <00:12.40>the <00:12.80>night");
        assert_eq!(lines[0].text, "When the night");
        assert_eq!(
            lines[0].syllables,
            vec![
                syllable(12_000, None, "When "),
                syllable(12_400, None, "the "),
                syllable(12_800, None, "night"),
            ]
        );
    }

    #[test]
    fn lrc_tag_between_words_ends_the_word_before_it() {
        let lines = parse_lrc("[00:12.00]<00:12.00>When<00:12.30> <00:12.40>the<00:12.60>");
        assert_eq!(lines[0].text, "When the");
        assert_eq!(lines[0].end_time_ms, Some(12_600));
        assert_eq!(
            lines[0].syllables,
            vec![
                syllable(12_000, Some(12_300), "When "),
                syllable(12_400, Some(12_600), "the"),
            ]
        );
    }

    #[test]
    fn lrc_line_with_broken_tags_keeps_only_its_words() {
        for broken in [
            "<00:1x.00> When <00:12.40> the night",
            "<00:75.00> When <00:12.40> the night",
            "<00:12.> When <00:12.40> the night",
            "<00:12.00 When <00:12.40> the night",
            "<00:12.00When <00:12.40> the night",
            "When <00:12.40> the night <00:13.00",
        ] {
            let lines = parse_lrc(&format!("[00:12.00] {broken}"));
            assert_eq!(
                lines,
                vec![LyricLine::new(Some(12_000), "When the night")],
                "{broken}"
            );
        }
    }

    #[test]
    fn lrc_word_times_that_make_no_sense_are_dropped() {
        for tagged in [
            "<00:12.00>When <00:12.80>the <00:12.40>night<00:13.00>",
            "<00:11.00>When <00:12.40>the <00:12.80>night<00:13.00>",
        ] {
            let lines = parse_lrc(&format!("[00:12.00]{tagged}"));
            assert_eq!(
                lines,
                vec![LyricLine::new(Some(12_000), "When the night")],
                "{tagged}"
            );
        }
    }

    #[test]
    fn lrc_text_with_ordinary_angle_brackets_is_left_alone() {
        for text in [
            "I <3 you",
            "a < b > c",
            "<i>Oh</i>  yeah",
            "<:3 5:30> <",
            "<3>",
        ] {
            let lines = parse_lrc(&format!("[00:12.00]{text}"));
            assert_eq!(lines, vec![LyricLine::new(Some(12_000), text)]);
        }
    }

    #[test]
    fn lrc_word_times_belong_to_the_repetition_they_fit() {
        let first = "<00:20.12>Repeated <00:20.60>chorus<00:21.50>";
        let second = "<01:05.00>Repeated <01:05.40>chorus<01:06.00>";
        for (tagged, owner) in [(first, 0), (second, 1)] {
            let lines = parse_lrc(&format!("[00:20.12][01:05.00]{tagged}"));
            assert_eq!(lines.len(), 2);
            for (idx, line) in lines.iter().enumerate() {
                assert_eq!(line.text, "Repeated chorus");
                assert_eq!(line.syllables.len(), if idx == owner { 2 } else { 0 });
                assert_eq!(line.end_time_ms.is_some(), idx == owner);
            }
            assert_spelled_out(&lines[owner]);
        }
    }

    #[test]
    fn direction_comes_from_the_letters() {
        let is_rtl = |text: &str| is_mostly_rtl(&[LyricLine::new(None, text)]);
        assert!(is_rtl("שלום עולם"));
        assert!(is_rtl("حبيبي يا نور العين"));
        assert!(is_rtl("حبيبي يا نور العين (oh yeah)"));
        assert!(!is_rtl("Hello world"));
        assert!(!is_rtl("Привет мир"));
        assert!(!is_rtl("Oh my habibi, حبيبي"));
        assert!(!is_rtl("♪ 123 !"));
        assert!(!is_mostly_rtl(&[]));
    }

    #[test]
    fn lrclib_lyrics_know_their_direction() {
        let record = |synced: Option<&str>, plain: Option<&str>| LrclibRecord {
            track_name: None,
            artist_name: None,
            duration: None,
            instrumental: None,
            plain_lyrics: plain.map(str::to_string),
            synced_lyrics: synced.map(str::to_string),
        };
        let is_rtl = |record| {
            parse_lrclib_record(TRACK, &record)
                .expect("has lyrics")
                .is_rtl
        };
        assert!(is_rtl(record(Some("[00:12.00]שלום עולם"), None)));
        assert!(is_rtl(record(None, Some("حبيبي يا نور العين"))));
        assert!(!is_rtl(record(Some("[00:12.00]Hello world"), None)));
        assert!(!is_rtl(record(None, Some("Hello world"))));
    }

    #[test]
    fn spotify_direction_flag_is_kept_or_worked_out() {
        let is_rtl = |words: &str, flag: bool| {
            let body = json!({ "lyrics": {
                "syncType": "UNSYNCED", "isRtlLanguage": flag, "lines": [{ "words": words }]
            } });
            parse_spotify_color_lyrics(TRACK, body.to_string().as_bytes())
                .expect("valid json")
                .is_rtl
        };
        assert!(is_rtl("Hello world", true));
        assert!(is_rtl("שלום עולם", false));
        assert!(!is_rtl("Hello world", false));
    }
}
