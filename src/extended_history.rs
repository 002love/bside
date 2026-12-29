//! Streaming local parser for Spotify Extended Streaming History exports (`.json` files and
//! `.zip` archives).
//!
//! Runs completely locally with zero external API calls. Streams JSON array elements directly
//! from each file or ZIP entry reader without buffering full uncompressed JSON payloads or whole
//! deserialized arrays in memory, and enforces strict typed safety limits against malformed
//! files and zip bombs.

use std::fmt;
use std::io::{BufReader, Cursor, Read};

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde::de::{DeserializeSeed, Deserializer, SeqAccess, Visitor};
use serde_json::Value;
use zip::ZipArchive;

use crate::db::SHORTEST_PLAY_MS;

/// Maximum combined upload payload accepted per import request (100 MB).
pub const MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;
/// Request body limit including multipart framing overhead (102 MB).
pub const MAX_REQUEST_BODY_BYTES: usize = MAX_UPLOAD_BYTES + 2 * 1024 * 1024;
/// Maximum number of files accepted in a single multipart upload.
pub const MAX_FILES_PER_REQUEST: usize = 64;
/// Maximum entries inspected inside a single ZIP archive.
pub const MAX_ZIP_ENTRIES: usize = 1_000;
/// Maximum uncompressed bytes allowed for any single JSON file (128 MB).
pub const MAX_ENTRY_UNCOMPRESSED_BYTES: u64 = 128 * 1024 * 1024;
/// Maximum total uncompressed JSON bytes processed across one import request (512 MB).
pub const MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 512 * 1024 * 1024;
/// Maximum total JSON array entries inspected per import request.
pub const MAX_TOTAL_ENTRIES: usize = 1_000_000;
/// Maximum accepted plays buffered per import request.
pub const MAX_ACCEPTED_PLAYS: usize = 500_000;
/// Maximum UTF-8 bytes kept for any single track/artist/album metadata string.
const MAX_FIELD_STRING_BYTES: usize = 512;
/// Sanity upper bound for a single play's `ms_played` (24 hours).
const MAX_MS_PLAYED: i64 = 24 * 60 * 60 * 1000;
/// Allow minor clock skew on exported timestamps (1 minute ahead of local clock).
const FUTURE_SKEW_MS: i64 = 60_000;

/// Typed parser failure so callers distinguish fatal safety limits from unreadable files
/// without brittle substring matching.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParseError {
    SafetyLimit(String),
    InvalidFile(String),
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SafetyLimit(msg) | Self::InvalidFile(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for ParseError {}

/// One uploaded `.json` or `.zip` file from the user.
#[derive(Debug, Clone)]
pub struct UploadedHistoryFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// One validated track listen parsed from a Spotify Extended Streaming History export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtendedHistoryPlay {
    pub track_uri: String,
    pub track_name: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    /// Start timestamp in epoch ms (`ts - ms_played`, matching live plays and Herodotus).
    pub played_at_ms: i64,
    /// Stop timestamp (`ts`) in epoch ms.
    pub ended_at_ms: i64,
    pub listened_ms: i64,
    pub was_skipped: Option<bool>,
}

/// Summary returned to the caller after parsing and importing Extended Streaming History files.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ExtendedImportReport {
    pub files_processed: usize,
    pub entries_total: usize,
    pub imported: usize,
    pub skipped_duplicates: usize,
    pub skipped_short: usize,
    pub skipped_non_track: usize,
    pub skipped_invalid: usize,
    pub errors: Vec<String>,
}

/// Parsed batch ready for transactional SQLite import.
#[derive(Debug, Default)]
pub struct ParsedExtendedHistory {
    pub plays: Vec<ExtendedHistoryPlay>,
    pub report: ExtendedImportReport,
}

fn is_valid_spotify_track_uri(uri: &str) -> bool {
    uri.strip_prefix("spotify:track:")
        .is_some_and(|id| id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn is_zip_payload(name: &str, bytes: &[u8]) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".zip") {
        return true;
    }
    bytes.len() >= 4 && (&bytes[..4] == b"PK\x03\x04" || &bytes[..4] == b"PK\x05\x06")
}

fn zip_entry_basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn is_ignored_zip_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with('/') || lower.contains("__macosx/") {
        return true;
    }
    let base = zip_entry_basename(&lower);
    base.is_empty() || base.starts_with("._") || !base.ends_with(".json")
}

fn is_official_audio_history_name(path: &str) -> bool {
    let base = zip_entry_basename(path).to_ascii_lowercase();
    (base.starts_with("streaming_history_audio") || base.starts_with("endsong"))
        && base.ends_with(".json")
}

fn is_known_non_audio_spotify_export_json(path: &str) -> bool {
    let base = zip_entry_basename(path).to_ascii_lowercase();
    base.starts_with("streaming_history_video")
        || base.starts_with("streaming_history_podcast")
        || base.starts_with("playlist")
        || matches!(
            base.as_str(),
            "userdata.json"
                | "yourlibrary.json"
                | "inferences.json"
                | "marquee.json"
                | "payments.json"
                | "identity.json"
                | "searchqueries.json"
                | "follow.json"
                | "identifiers.json"
                | "duo_new_family_verification.json"
                | "your_sound_capsule.json"
        )
}

fn cap_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() <= MAX_FIELD_STRING_BYTES {
        return trimmed.to_string();
    }
    let mut end = MAX_FIELD_STRING_BYTES;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    trimmed[..end].to_string()
}

/// Reader wrapper that tracks exact bytes read, strips an optional leading UTF-8 BOM, and
/// returns an `io::Error` immediately if a per-file or aggregate byte budget is exceeded.
struct BoundedBomReader<R: Read> {
    inner: R,
    max_bytes: u64,
    bytes_read: u64,
    exceeded: bool,
    bom_checked: bool,
    bom_buf: [u8; 3],
    bom_len: usize,
    bom_pos: usize,
}

impl<R: Read> BoundedBomReader<R> {
    fn new(inner: R, max_bytes: u64) -> Self {
        Self {
            inner,
            max_bytes,
            bytes_read: 0,
            exceeded: false,
            bom_checked: false,
            bom_buf: [0; 3],
            bom_len: 0,
            bom_pos: 0,
        }
    }

    fn read_checked(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.bytes_read = self.bytes_read.saturating_add(n as u64);
        if self.bytes_read > self.max_bytes {
            self.exceeded = true;
            return Err(std::io::Error::other("safety byte limit exceeded"));
        }
        Ok(n)
    }
}

impl<R: Read> Read for BoundedBomReader<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        if !self.bom_checked {
            self.bom_checked = true;
            let mut buf = [0u8; 3];
            let mut filled = 0;
            while filled < 3 {
                match self.read_checked(&mut buf[filled..3]) {
                    Ok(0) => break,
                    Ok(n) => filled += n,
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(err) => return Err(err),
                }
            }
            if filled == 3 && buf == [0xEF, 0xBB, 0xBF] {
                self.bom_len = 0;
                self.bom_pos = 0;
            } else {
                self.bom_buf = buf;
                self.bom_len = filled;
                self.bom_pos = 0;
            }
        }
        if self.bom_pos < self.bom_len {
            let avail = self.bom_len - self.bom_pos;
            let take = avail.min(out.len());
            out[..take].copy_from_slice(&self.bom_buf[self.bom_pos..self.bom_pos + take]);
            self.bom_pos += take;
            return Ok(take);
        }
        self.read_checked(out)
    }
}

#[derive(Default)]
struct FileStreamStats {
    entries_seen: usize,
    recognized_schema: bool,
    limit_hit: Option<String>,
    plays: Vec<ExtendedHistoryPlay>,
    skipped_short: usize,
    skipped_non_track: usize,
    skipped_invalid: usize,
}

fn has_extended_history_keys(map: &serde_json::Map<String, Value>) -> bool {
    map.contains_key("ts")
        || map.contains_key("ms_played")
        || map.contains_key("spotify_track_uri")
        || map.contains_key("master_metadata_track_name")
        || map.contains_key("spotify_episode_uri")
        || map.contains_key("audiobook_uri")
}

struct StreamingHistoryArray<'a> {
    now_ms: i64,
    global_entries_remaining: usize,
    global_plays_remaining: usize,
    stats: &'a mut FileStreamStats,
}

impl<'de> DeserializeSeed<'de> for StreamingHistoryArray<'_> {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for StreamingHistoryArray<'_> {
    type Value = ();

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a JSON array of Spotify Extended Streaming History entries")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let mut entries_remaining = self.global_entries_remaining;
        let mut plays_remaining = self.global_plays_remaining;

        while let Some(value) = seq.next_element::<Value>()? {
            if entries_remaining == 0 {
                self.stats.limit_hit = Some(format!(
                    "Upload exceeds the {MAX_TOTAL_ENTRIES}-entry safety limit"
                ));
                return Err(serde::de::Error::custom("entry limit exceeded"));
            }
            entries_remaining -= 1;
            self.stats.entries_seen += 1;

            let Some(map) = value.as_object() else {
                self.stats.skipped_invalid += 1;
                continue;
            };
            if has_extended_history_keys(map) {
                self.stats.recognized_schema = true;
            }

            let track_uri_opt = match map.get("spotify_track_uri") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) => {
                    let trimmed = s.trim();
                    is_valid_spotify_track_uri(trimmed).then_some(trimmed)
                }
                Some(_) => {
                    self.stats.skipped_invalid += 1;
                    continue;
                }
            };
            let Some(track_uri) = track_uri_opt else {
                self.stats.skipped_non_track += 1;
                continue;
            };

            let Some(ms_played) = map.get("ms_played").and_then(Value::as_i64) else {
                self.stats.skipped_invalid += 1;
                continue;
            };
            if !(0..=MAX_MS_PLAYED).contains(&ms_played) {
                self.stats.skipped_invalid += 1;
                continue;
            }
            if ms_played < SHORTEST_PLAY_MS {
                self.stats.skipped_short += 1;
                continue;
            }

            let Some(ended_at_ms) = map
                .get("ts")
                .and_then(Value::as_str)
                .map(str::trim)
                .and_then(|ts| DateTime::parse_from_rfc3339(ts).ok())
                .map(|dt| dt.timestamp_millis())
            else {
                self.stats.skipped_invalid += 1;
                continue;
            };

            let max_allowed_ms = self.now_ms.saturating_add(FUTURE_SKEW_MS);
            if ended_at_ms <= 0 || ended_at_ms > max_allowed_ms {
                self.stats.skipped_invalid += 1;
                continue;
            }
            let played_at_ms = ended_at_ms.saturating_sub(ms_played);
            if played_at_ms <= 0 || played_at_ms > max_allowed_ms {
                self.stats.skipped_invalid += 1;
                continue;
            }

            let was_skipped = match map.get("skipped") {
                None | Some(Value::Null) => None,
                Some(Value::Bool(b)) => Some(*b),
                Some(_) => None,
            };

            let track_name = map
                .get("master_metadata_track_name")
                .and_then(Value::as_str)
                .map(cap_string)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| track_uri.to_string());
            let artist_name = map
                .get("master_metadata_album_artist_name")
                .and_then(Value::as_str)
                .map(cap_string)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Unknown Artist".to_string());
            let album_name = map
                .get("master_metadata_album_album_name")
                .and_then(Value::as_str)
                .map(cap_string)
                .filter(|s| !s.is_empty());

            if plays_remaining == 0 {
                self.stats.limit_hit = Some(format!(
                    "Upload exceeds the {MAX_ACCEPTED_PLAYS}-play safety limit"
                ));
                return Err(serde::de::Error::custom("play limit exceeded"));
            }
            plays_remaining -= 1;

            self.stats.plays.push(ExtendedHistoryPlay {
                track_uri: track_uri.to_string(),
                track_name,
                artist_name,
                album_name,
                played_at_ms,
                ended_at_ms,
                listened_ms: ms_played,
                was_skipped,
            });
        }

        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
struct ParseLimits {
    max_entry_uncompressed_bytes: u64,
    max_total_uncompressed_bytes: u64,
    max_total_entries: usize,
    max_accepted_plays: usize,
}

impl Default for ParseLimits {
    fn default() -> Self {
        Self {
            max_entry_uncompressed_bytes: MAX_ENTRY_UNCOMPRESSED_BYTES,
            max_total_uncompressed_bytes: MAX_TOTAL_UNCOMPRESSED_BYTES,
            max_total_entries: MAX_TOTAL_ENTRIES,
            max_accepted_plays: MAX_ACCEPTED_PLAYS,
        }
    }
}

struct ParseContext {
    now_ms: i64,
    limits: ParseLimits,
    total_uncompressed: u64,
    total_entries_inspected: usize,
}

fn stream_single_json<R: Read>(
    label: &str,
    reader: R,
    max_bytes: u64,
    ctx: &mut ParseContext,
    parsed: &mut ParsedExtendedHistory,
) -> Result<(), ParseError> {
    let mut bounded = BoundedBomReader::new(reader, max_bytes);
    let mut stats = FileStreamStats::default();

    let entries_remaining = ctx
        .limits
        .max_total_entries
        .saturating_sub(ctx.total_entries_inspected);
    let plays_remaining = ctx
        .limits
        .max_accepted_plays
        .saturating_sub(parsed.plays.len());

    let res = {
        let mut de = serde_json::Deserializer::from_reader(BufReader::new(&mut bounded));
        let seed = StreamingHistoryArray {
            now_ms: ctx.now_ms,
            global_entries_remaining: entries_remaining,
            global_plays_remaining: plays_remaining,
            stats: &mut stats,
        };
        let parsed_res = seed.deserialize(&mut de);
        if parsed_res.is_ok() {
            de.end()
        } else {
            parsed_res
        }
    };

    // Always charge cumulative uncompressed bytes and inspected entries — even when a file
    // fails JSON parsing or schema recognition — so crafted ZIP archives with many failing
    // entries can never bypass aggregate safety limits.
    ctx.total_uncompressed = ctx.total_uncompressed.saturating_add(bounded.bytes_read);
    ctx.total_entries_inspected = ctx
        .total_entries_inspected
        .saturating_add(stats.entries_seen);

    if bounded.exceeded || ctx.total_uncompressed > ctx.limits.max_total_uncompressed_bytes {
        return Err(ParseError::SafetyLimit(format!(
            "Uncompressed data in \"{label}\" exceeds the safety limit ({} MB per file / {} MB total)",
            ctx.limits.max_entry_uncompressed_bytes / (1024 * 1024),
            ctx.limits.max_total_uncompressed_bytes / (1024 * 1024)
        )));
    }
    if let Some(limit_msg) = stats.limit_hit {
        return Err(ParseError::SafetyLimit(limit_msg));
    }
    if ctx.total_entries_inspected > ctx.limits.max_total_entries {
        return Err(ParseError::SafetyLimit(format!(
            "Upload exceeds the {}-entry safety limit",
            ctx.limits.max_total_entries
        )));
    }
    if let Err(err) = res {
        return Err(ParseError::InvalidFile(format!(
            "\"{label}\" is not a valid Spotify Extended Streaming History JSON array: {err}"
        )));
    }

    if stats.entries_seen > 0 && !stats.recognized_schema {
        return Err(ParseError::InvalidFile(format!(
            "\"{label}\" does not look like a Spotify Extended Streaming History file (expected fields like ts, ms_played, spotify_track_uri)"
        )));
    }

    parsed.report.files_processed += 1;
    parsed.report.entries_total += stats.entries_seen;
    parsed.report.skipped_short += stats.skipped_short;
    parsed.report.skipped_non_track += stats.skipped_non_track;
    parsed.report.skipped_invalid += stats.skipped_invalid;
    parsed.plays.extend(stats.plays);
    Ok(())
}

fn stream_zip_archive(
    archive_name: &str,
    bytes: &[u8],
    ctx: &mut ParseContext,
    parsed: &mut ParsedExtendedHistory,
) -> Result<(), ParseError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| ParseError::InvalidFile(format!("Could not open ZIP archive \"{archive_name}\": {e}")))?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(ParseError::SafetyLimit(format!(
            "ZIP archive \"{archive_name}\" contains too many entries (limit: {MAX_ZIP_ENTRIES})"
        )));
    }

    let mut official_indices = Vec::new();
    let mut fallback_indices = Vec::new();

    for i in 0..archive.len() {
        let entry = archive.by_index_raw(i).map_err(|e| {
            ParseError::InvalidFile(format!("Could not inspect entry in \"{archive_name}\": {e}"))
        })?;
        let name = entry.name();
        if entry.is_dir() || is_ignored_zip_path(name) {
            continue;
        }
        if is_official_audio_history_name(name) {
            official_indices.push(i);
        } else if !is_known_non_audio_spotify_export_json(name) {
            fallback_indices.push(i);
        }
    }

    let selected = if !official_indices.is_empty() {
        official_indices
    } else {
        fallback_indices
    };

    if selected.is_empty() {
        return Err(ParseError::InvalidFile(format!(
            "ZIP archive \"{archive_name}\" does not contain any Spotify Extended Streaming History JSON files"
        )));
    }

    for idx in selected {
        let entry = archive.by_index(idx).map_err(|e| {
            ParseError::InvalidFile(format!("Could not read entry from \"{archive_name}\": {e}"))
        })?;
        let display_name = zip_entry_basename(entry.name()).to_string();

        if entry.size() > ctx.limits.max_entry_uncompressed_bytes {
            return Err(ParseError::SafetyLimit(format!(
                "\"{display_name}\" exceeds the {} MB per-file safety limit",
                ctx.limits.max_entry_uncompressed_bytes / (1024 * 1024)
            )));
        }

        let remaining_budget = ctx
            .limits
            .max_total_uncompressed_bytes
            .saturating_sub(ctx.total_uncompressed)
            .min(ctx.limits.max_entry_uncompressed_bytes);
        if remaining_budget == 0 && entry.size() > 0 {
            return Err(ParseError::SafetyLimit(format!(
                "Uncompressed data in \"{archive_name}\" exceeds the {} MB total safety limit",
                ctx.limits.max_total_uncompressed_bytes / (1024 * 1024)
            )));
        }

        match stream_single_json(&display_name, entry, remaining_budget, ctx, parsed) {
            Ok(()) => {}
            Err(err @ ParseError::SafetyLimit(_)) => return Err(err),
            Err(ParseError::InvalidFile(msg)) => parsed.report.errors.push(msg),
        }
    }

    Ok(())
}

/// Parses one or more uploaded `.json` or `.zip` Spotify Extended Streaming History files.
///
/// Fails with `ParseError::SafetyLimit` if any archive or file exceeds safety bounds, or
/// `ParseError::InvalidFile` if zero valid history files could be parsed.
pub fn parse_uploaded_files(
    files: &[UploadedHistoryFile],
) -> Result<ParsedExtendedHistory, ParseError> {
    parse_uploaded_files_at(files, Utc::now().timestamp_millis())
}

pub(crate) fn parse_uploaded_files_at(
    files: &[UploadedHistoryFile],
    now_ms: i64,
) -> Result<ParsedExtendedHistory, ParseError> {
    parse_uploaded_files_with_limits(files, now_ms, ParseLimits::default())
}

fn parse_uploaded_files_with_limits(
    files: &[UploadedHistoryFile],
    now_ms: i64,
    limits: ParseLimits,
) -> Result<ParsedExtendedHistory, ParseError> {
    if files.is_empty() {
        return Err(ParseError::InvalidFile(
            "Choose at least one .json or .zip file to import".to_string(),
        ));
    }
    if files.len() > MAX_FILES_PER_REQUEST {
        return Err(ParseError::SafetyLimit(format!(
            "Too many files in one upload (limit: {MAX_FILES_PER_REQUEST})"
        )));
    }

    let mut ctx = ParseContext {
        now_ms,
        limits,
        total_uncompressed: 0,
        total_entries_inspected: 0,
    };
    let mut parsed = ParsedExtendedHistory::default();

    for file in files {
        let label = if file.name.trim().is_empty() {
            "upload".to_string()
        } else {
            file.name.trim().to_string()
        };

        if file.bytes.is_empty() {
            parsed.report.errors.push(format!("\"{label}\" is empty"));
            continue;
        }

        if is_zip_payload(&label, &file.bytes) {
            match stream_zip_archive(&label, &file.bytes, &mut ctx, &mut parsed) {
                Ok(()) => {}
                Err(err @ ParseError::SafetyLimit(_)) => return Err(err),
                Err(ParseError::InvalidFile(msg)) => parsed.report.errors.push(msg),
            }
        } else {
            let remaining_budget = ctx
                .limits
                .max_total_uncompressed_bytes
                .saturating_sub(ctx.total_uncompressed)
                .min(ctx.limits.max_entry_uncompressed_bytes);
            if file.bytes.len() as u64 > remaining_budget {
                return Err(ParseError::SafetyLimit(format!(
                    "Upload exceeds the safety size limit ({} MB per file / {} MB total)",
                    ctx.limits.max_entry_uncompressed_bytes / (1024 * 1024),
                    ctx.limits.max_total_uncompressed_bytes / (1024 * 1024)
                )));
            }
            match stream_single_json(
                &label,
                Cursor::new(file.bytes.as_slice()),
                remaining_budget,
                &mut ctx,
                &mut parsed,
            ) {
                Ok(()) => {}
                Err(err @ ParseError::SafetyLimit(_)) => return Err(err),
                Err(ParseError::InvalidFile(msg)) => parsed.report.errors.push(msg),
            }
        }
    }

    if parsed.report.files_processed == 0 {
        let detail = parsed.report.errors.first().cloned().unwrap_or_else(|| {
            "No valid Spotify Extended Streaming History files found".to_string()
        });
        return Err(ParseError::InvalidFile(detail));
    }

    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    use super::*;

    const NOW_MS: i64 = 1_800_000_000_000; // 2027-01-15

    fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, data) in entries {
                zip.start_file(*name, opts).unwrap();
                zip.write_all(data).unwrap();
            }
            zip.finish().unwrap();
        }
        buf
    }

    #[test]
    fn parses_standard_json_filtering_short_non_tracks_and_invalid_entries() {
        let json = br#"[
            {
                "ts": "2024-03-15T18:42:10Z",
                "ms_played": 214320,
                "master_metadata_track_name": "One More Time",
                "master_metadata_album_artist_name": "Daft Punk",
                "master_metadata_album_album_name": "Discovery",
                "spotify_track_uri": "spotify:track:0DiWol3AO6WpXZgp0goxAV",
                "skipped": false
            },
            {
                "ts": "2024-03-15T18:43:00Z",
                "ms_played": 12000,
                "master_metadata_track_name": "Skipped Quick",
                "master_metadata_album_artist_name": "Daft Punk",
                "spotify_track_uri": "spotify:track:5o126gjHW5VqsPQb7Rf2IM",
                "skipped": true
            },
            {
                "ts": "2024-03-15T19:00:00Z",
                "ms_played": 600000,
                "episode_name": "Podcast Ep 1",
                "spotify_track_uri": null,
                "spotify_episode_uri": "spotify:episode:1111111111111111111111"
            },
            {
                "ts": "not-a-timestamp",
                "ms_played": 180000,
                "master_metadata_track_name": "Broken Date",
                "master_metadata_album_artist_name": "Artist",
                "spotify_track_uri": "spotify:track:4cOdK2wGLETKBW3PvgPWqT"
            },
            {
                "ts": "2099-01-01T00:00:00Z",
                "ms_played": 180000,
                "master_metadata_track_name": "Future Song",
                "master_metadata_album_artist_name": "Artist",
                "spotify_track_uri": "spotify:track:4cOdK2wGLETKBW3PvgPWqT"
            },
            {
                "ts": "2024-03-15T20:00:00Z",
                "ms_played": "wrong-type",
                "spotify_track_uri": "spotify:track:4cOdK2wGLETKBW3PvgPWqT"
            },
            {
                "ts": "2024-03-15T20:00:00Z",
                "ms_played": 45000,
                "master_metadata_track_name": "\u041f\u0440\u0438\u0432\u0435\u0442 \u2728",
                "master_metadata_album_artist_name": "Bj\u00f6rk",
                "master_metadata_album_album_name": null,
                "spotify_track_uri": "spotify:track:4cOdK2wGLETKBW3PvgPWqT"
            }
        ]"#;

        let parsed = parse_uploaded_files_at(
            &[UploadedHistoryFile {
                name: "Streaming_History_Audio_2024_0.json".to_string(),
                bytes: json.to_vec(),
            }],
            NOW_MS,
        )
        .expect("parse");

        assert_eq!(parsed.report.files_processed, 1);
        assert_eq!(parsed.report.entries_total, 7);
        assert_eq!(parsed.plays.len(), 2);
        assert_eq!(parsed.report.skipped_short, 1);
        assert_eq!(parsed.report.skipped_non_track, 1);
        assert_eq!(parsed.report.skipped_invalid, 3);
        assert!(parsed.report.errors.is_empty());

        let first = &parsed.plays[0];
        assert_eq!(first.track_uri, "spotify:track:0DiWol3AO6WpXZgp0goxAV");
        assert_eq!(first.track_name, "One More Time");
        assert_eq!(first.artist_name, "Daft Punk");
        assert_eq!(first.album_name.as_deref(), Some("Discovery"));
        assert_eq!(first.listened_ms, 214_320);
        assert_eq!(first.ended_at_ms - first.played_at_ms, 214_320);
        assert_eq!(first.was_skipped, Some(false));

        let second = &parsed.plays[1];
        assert_eq!(second.track_name, "Привет ✨");
        assert_eq!(second.artist_name, "Björk");
        assert_eq!(second.album_name, None);
        assert_eq!(second.was_skipped, None);
    }

    #[test]
    fn rejects_future_end_timestamp_even_when_start_is_in_past() {
        // ts is 10 minutes in the future, ms_played is 1 hour (so start looks in the past).
        let future_end = DateTime::from_timestamp_millis(NOW_MS + 10 * 60 * 1000)
            .unwrap()
            .to_rfc3339();
        let json = format!(
            r#"[{{"ts":"{future_end}","ms_played":3600000,"master_metadata_track_name":"Song","master_metadata_album_artist_name":"Artist","spotify_track_uri":"spotify:track:0DiWol3AO6WpXZgp0goxAV"}}]"#
        );

        let parsed = parse_uploaded_files_at(
            &[UploadedHistoryFile {
                name: "Streaming_History_Audio_2027_0.json".to_string(),
                bytes: json.into_bytes(),
            }],
            NOW_MS,
        )
        .expect("parse");

        assert!(parsed.plays.is_empty());
        assert_eq!(parsed.report.skipped_invalid, 1);
    }

    #[test]
    fn rejects_unrelated_json_arrays_without_history_fields() {
        let err = parse_uploaded_files_at(
            &[UploadedHistoryFile {
                name: "random.json".to_string(),
                bytes: br#"[{"foo":"bar"},{"baz":123}]"#.to_vec(),
            }],
            NOW_MS,
        )
        .expect_err("must reject non-history schema");
        assert!(matches!(err, ParseError::InvalidFile(_)));
    }

    #[test]
    fn reads_official_zip_ignoring_video_readme_and_macosx_junk() {
        let audio = br#"[{
            "ts": "2024-03-15T18:42:10Z",
            "ms_played": 180000,
            "master_metadata_track_name": "One More Time",
            "master_metadata_album_artist_name": "Daft Punk",
            "spotify_track_uri": "spotify:track:0DiWol3AO6WpXZgp0goxAV"
        }]"#;
        let zip_bytes = make_zip(&[
            ("Spotify Extended Streaming History/Streaming_History_Audio_2023-2024_0.json", audio),
            ("Spotify Extended Streaming History/Streaming_History_Video_2023-2024_0.json", b"{not valid audio}"),
            ("Spotify Extended Streaming History/ReadMeFirst_ExtendedStreamingHistory.pdf", b"%PDF-1.4"),
            ("__MACOSX/Spotify Extended Streaming History/._Streaming_History_Audio_2023-2024_0.json", b"\x00\x05\x16"),
        ]);

        let parsed = parse_uploaded_files_at(
            &[UploadedHistoryFile {
                name: "my_spotify_data.zip".to_string(),
                bytes: zip_bytes,
            }],
            NOW_MS,
        )
        .expect("parse zip");

        assert_eq!(parsed.report.files_processed, 1);
        assert_eq!(parsed.plays.len(), 1);
        assert!(parsed.report.errors.is_empty());
    }

    #[test]
    fn rejects_empty_and_malformed_uploads_cleanly() {
        assert!(matches!(
            parse_uploaded_files_at(&[], NOW_MS),
            Err(ParseError::InvalidFile(_))
        ));
        assert!(matches!(
            parse_uploaded_files_at(
                &[UploadedHistoryFile {
                    name: "broken.json".to_string(),
                    bytes: b"{not an array}".to_vec(),
                }],
                NOW_MS,
            ),
            Err(ParseError::InvalidFile(_))
        ));
        let empty_zip = make_zip(&[("readme.txt", b"hello")]);
        assert!(matches!(
            parse_uploaded_files_at(
                &[UploadedHistoryFile {
                    name: "no_json.zip".to_string(),
                    bytes: empty_zip,
                }],
                NOW_MS,
            ),
            Err(ParseError::InvalidFile(_))
        ));
    }

    #[test]
    fn rejects_zip_with_too_many_entries_as_typed_safety_limit() {
        let mut buf = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            for i in 0..=MAX_ZIP_ENTRIES {
                zip.start_file(format!("f_{i}.txt"), opts).unwrap();
            }
            zip.finish().unwrap();
        }
        let err = parse_uploaded_files_at(
            &[UploadedHistoryFile {
                name: "many.zip".to_string(),
                bytes: buf,
            }],
            NOW_MS,
        )
        .expect_err("must reject excessive entries");
        assert!(matches!(err, ParseError::SafetyLimit(_)));
    }

    #[test]
    fn accepts_utf8_bom_and_legacy_endsong_files_in_zip() {
        let mut bom_json = vec![0xEF, 0xBB, 0xBF];
        bom_json.extend_from_slice(
            br#"[{"ts":"2023-05-01T12:00:00Z","ms_played":90000,"master_metadata_track_name":"Track","master_metadata_album_artist_name":"Artist","spotify_track_uri":"spotify:track:0DiWol3AO6WpXZgp0goxAV"}]"#,
        );
        let zip_bytes = make_zip(&[("MyData/endsong_0.json", &bom_json)]);

        let parsed = parse_uploaded_files_at(
            &[UploadedHistoryFile {
                name: "MyData.zip".to_string(),
                bytes: zip_bytes,
            }],
            NOW_MS,
        )
        .expect("parse legacy endsong zip");

        assert_eq!(parsed.report.files_processed, 1);
        assert_eq!(parsed.plays.len(), 1);
    }

    #[test]
    fn failing_zip_entries_still_charge_total_uncompressed_byte_limit() {
        // 5 entries each 400 bytes of invalid JSON = 2,000 bytes total > 1,000 byte aggregate cap.
        let mut invalid_payload = vec![b' '; 399];
        invalid_payload.push(b'}');
        let zip_bytes = make_zip(&[
            ("a.json", &invalid_payload),
            ("b.json", &invalid_payload),
            ("c.json", &invalid_payload),
            ("d.json", &invalid_payload),
            ("e.json", &invalid_payload),
        ]);
        let limits = ParseLimits {
            max_entry_uncompressed_bytes: 500,
            max_total_uncompressed_bytes: 1_000,
            max_total_entries: 100,
            max_accepted_plays: 100,
        };
        let err = parse_uploaded_files_with_limits(
            &[UploadedHistoryFile {
                name: "bomb.zip".to_string(),
                bytes: zip_bytes,
            }],
            NOW_MS,
            limits,
        )
        .expect_err("aggregate byte cap must trip even on invalid JSON entries");
        assert!(matches!(err, ParseError::SafetyLimit(_)));
    }

    #[test]
    fn unrecognized_schema_zip_entries_still_charge_total_entry_limit() {
        // 4 entries each with 10 unrecognized objects = 40 > 25 total entry limit.
        let unrecognized = br#"[{"a":1},{"a":2},{"a":3},{"a":4},{"a":5},{"a":6},{"a":7},{"a":8},{"a":9},{"a":10}]"#;
        let zip_bytes = make_zip(&[
            ("a.json", unrecognized),
            ("b.json", unrecognized),
            ("c.json", unrecognized),
            ("d.json", unrecognized),
        ]);
        let limits = ParseLimits {
            max_entry_uncompressed_bytes: 64 * 1024,
            max_total_uncompressed_bytes: 256 * 1024,
            max_total_entries: 25,
            max_accepted_plays: 100,
        };
        let err = parse_uploaded_files_with_limits(
            &[UploadedHistoryFile {
                name: "cpu_bomb.zip".to_string(),
                bytes: zip_bytes,
            }],
            NOW_MS,
            limits,
        )
        .expect_err("aggregate entry cap must trip even on unrecognized schema entries");
        assert!(matches!(err, ParseError::SafetyLimit(_)));
    }

    #[test]
    fn bounded_bom_reader_halts_mid_stream_when_limit_exceeded() {
        let payload = vec![b'x'; 200];
        let mut reader = BoundedBomReader::new(Cursor::new(payload), 64);
        let mut buf = Vec::new();
        let err = reader.read_to_end(&mut buf);
        assert!(err.is_err());
        assert!(reader.exceeded);
        assert!(buf.len() <= 64);
    }
}
