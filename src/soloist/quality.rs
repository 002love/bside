//! Audio quality, loudness normalization, Spotify server-side device settings,
//! legacy prefs fallback, verbose log stream readout, and log redaction.

use std::path::Path;

use anyhow::Result;
use librespot_core::session::Session;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::install::write_private_atomic;

const WRITE_DEVICE_VALUE_PATH: &str =
    "/playback-settings/spotify.playbacksettings.PlaybackSettingsService/WriteDeviceValue";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioQuality {
    Normal,
    High,
    #[default]
    VeryHigh,
    Lossless,
}

impl AudioQuality {
    /// Value sent to `PlaybackSettingsService/WriteDeviceValue` (`AUDIO_QUALITY`).
    pub fn server_value(self) -> u8 {
        match self {
            Self::Normal => 2,
            Self::High => 3,
            Self::VeryHigh => 4,
            Self::Lossless => 6,
        }
    }

    /// Value written to legacy `settings/Users/*/prefs` (`audio.play_bitrate_enumeration`).
    pub fn prefs_value(self) -> u8 {
        match self {
            Self::Normal => 2,
            Self::High => 3,
            Self::VeryHigh => 4,
            Self::Lossless => 5,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoudnessNormalization {
    Off,
    Quiet,
    #[default]
    Normal,
    Loud,
}

impl LoudnessNormalization {
    pub fn cli_flag(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Quiet => "quiet",
            Self::Normal => "normal",
            Self::Loud => "loud",
        }
    }

    pub fn enabled(self) -> bool {
        !matches!(self, Self::Off)
    }
}

/// Real-time measured audio format for the currently playing track.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StreamInfo {
    pub tier: Option<String>,
    pub source_bit_depth: Option<u8>,
    pub codec: Option<String>,
    pub bitrate_kbps: Option<u32>,
    pub sample_rate_hz: Option<u32>,
    pub sample_format: Option<String>,
    pub output_format: Option<String>,
    pub gain_db: Option<f64>,
    pub label: String,
    pub lossless: bool,
}

impl StreamInfo {
    pub fn from_ws_quality(tier: &str, source_bit_depth: Option<u8>) -> Option<Self> {
        let normalized = tier.trim().to_ascii_lowercase();
        if normalized.is_empty() || normalized == "unknown" {
            return None;
        }
        let lossless = normalized == "lossless";
        let (codec, bitrate_kbps, label) = match normalized.as_str() {
            "lossless" => (
                Some("FLAC".to_string()),
                None,
                match source_bit_depth {
                    Some(bits) => format!("FLAC {bits}-bit / 44.1 kHz"),
                    None => "FLAC Lossless".to_string(),
                },
            ),
            "very_high" => (
                Some("Vorbis".to_string()),
                Some(320),
                "Vorbis 320 kbps".to_string(),
            ),
            "high" => (
                Some("Vorbis".to_string()),
                Some(160),
                "Vorbis 160 kbps".to_string(),
            ),
            "normal" => (
                Some("Vorbis".to_string()),
                Some(96),
                "Vorbis 96 kbps".to_string(),
            ),
            "low" => (
                Some("Vorbis".to_string()),
                Some(24),
                "Vorbis 24 kbps".to_string(),
            ),
            other => (None, None, other.to_string()),
        };
        Some(Self {
            tier: Some(normalized),
            source_bit_depth,
            codec,
            bitrate_kbps,
            sample_rate_hz: if lossless { Some(44_100) } else { None },
            sample_format: None,
            output_format: None,
            gain_db: None,
            label,
            lossless,
        })
    }

    pub fn merge_log_stream(&mut self, log: &LogStream) {
        if !log.codec.is_empty() {
            let lossless = matches!(log.codec.as_str(), "flac" | "alac");
            self.lossless = lossless;
            self.codec = Some(log.codec_name());
            if log.sample_rate > 0 {
                self.sample_rate_hz = Some(log.sample_rate);
            }
            if !lossless && log.kbps() > 0 {
                self.bitrate_kbps = Some(log.kbps());
            }
            if let Some(bits) = log.bit_depth() {
                self.source_bit_depth = self.source_bit_depth.or(Some(bits));
            }
            if !log.sample_format.is_empty() {
                self.sample_format = Some(log.sample_format.clone());
            }
            if !log.output.is_empty() {
                self.output_format = Some(log.output.clone());
            }
            if log.gain_db.is_some() {
                self.gain_db = log.gain_db;
            }
            self.label = self.format_label();
        }
    }

    pub fn format_label(&self) -> String {
        let codec = self.codec.as_deref().unwrap_or("Audio");
        if self.lossless {
            let khz = self.sample_rate_hz.map(format_khz);
            match (self.source_bit_depth, khz) {
                (Some(bits), Some(khz)) => format!("{codec} {bits}-bit / {khz} kHz"),
                (Some(bits), None) => format!("{codec} {bits}-bit"),
                (None, Some(khz)) => format!("{codec} {khz} kHz"),
                (None, None) => format!("{codec} Lossless"),
            }
        } else if let Some(kbps) = self.bitrate_kbps
            && kbps > 0
        {
            format!("{codec} {kbps} kbps")
        } else {
            codec.to_string()
        }
    }
}

fn format_khz(hz: u32) -> String {
    let khz = format!("{:.1}", f64::from(hz) / 1000.0);
    khz.strip_suffix(".0").unwrap_or(&khz).to_string()
}

/// Writes Spotify's server-side per-device playback settings (`AUDIO_QUALITY` and `NORMALIZE`).
///
/// Must NOT go through `SpClient` directly because `SpClient` appends query parameters
/// that make `PlaybackSettingsService` answer 404.
pub async fn write_device_settings(
    session: &Session,
    http: &reqwest::Client,
    device_id: &str,
    quality: AudioQuality,
    normalization: LoudnessNormalization,
) -> Result<()> {
    let base = session.spclient().base_url().await?;
    let token = session.login5().auth_token().await?;
    let client_token = session.spclient().client_token().await?;

    let body = serde_json::to_vec(&json!({
        "device_descriptor": { "device_id": device_id },
        "field": [
            { "id": "AUDIO_QUALITY", "value": { "int_value": quality.server_value() } },
            { "id": "NORMALIZE", "value": { "bool_value": normalization.enabled() } },
        ],
    }))?;

    http.post(format!("{base}{WRITE_DEVICE_VALUE_PATH}"))
        .timeout(std::time::Duration::from_secs(10))
        .bearer_auth(token.access_token)
        .header("client-token", client_token)
        .header("content-type", "application/json")
        .body(body)
        .send()
        .await?
        .error_for_status()?;
    Ok(())
}

/// Writes legacy prefs files inside `<data_dir>/settings/` for accounts not yet
/// migrated to server-side device settings.
pub fn apply_legacy_prefs(
    data_dir: &Path,
    quality: AudioQuality,
    normalization: LoudnessNormalization,
) {
    let settings = data_dir.join("settings");
    if std::fs::create_dir_all(&settings).is_err() {
        return;
    }
    let users = std::fs::read_dir(settings.join("Users"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|user| user.path().join("prefs"))
        .filter(|path| path.is_file());
    for path in std::iter::once(settings.join("prefs")).chain(users) {
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(_) => continue,
        };
        let updated = merge_prefs(&text, quality, normalization);
        if updated != text
            && let Err(err) = write_private_atomic(&path, updated.as_bytes())
        {
            log::warn!("Could not write Soloist legacy prefs: {err}");
        }
    }
}

pub fn merge_prefs(
    existing: &str,
    quality: AudioQuality,
    normalization: LoudnessNormalization,
) -> String {
    let q = quality.prefs_value().to_string();
    let norm = normalization.enabled().to_string();
    let entries = [
        ("audio.play_bitrate_enumeration", q.as_str()),
        ("audio.play_bitrate_non_metered_enumeration", q.as_str()),
        ("audio.play_bitrate_non_metered_migrated", "true"),
        ("audio.normalize_v2", norm.as_str()),
    ];
    let mut lines: Vec<String> = existing
        .split('\n')
        .map(|line| line.trim_end_matches('\r'))
        .filter(|line| !line.is_empty())
        .filter(|line| {
            let key = line.split('=').next().unwrap_or_default();
            !entries.iter().any(|(wanted, _)| *wanted == key)
        })
        .map(str::to_string)
        .collect();
    for (key, value) in entries {
        lines.push(format!("{key}={value}"));
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct LogStream {
    pub uri: String,
    pub codec: String,
    pub bitrate: u32,
    pub average_bitrate: u32,
    pub sample_rate: u32,
    pub sample_format: String,
    pub output: String,
    pub gain_db: Option<f64>,
}

const TIER_16_BIT: u32 = 700_000;
const TIER_24_BIT: u32 = 1_400_000;

impl LogStream {
    pub fn lossless(&self) -> bool {
        matches!(self.codec.as_str(), "flac" | "alac")
    }

    pub fn codec_name(&self) -> String {
        match self.codec.as_str() {
            "vorbis" => "Vorbis".into(),
            "opus" => "Opus".into(),
            other => other.to_ascii_uppercase(),
        }
    }

    pub fn kbps(&self) -> u32 {
        let bits = if self.average_bitrate > 0 {
            self.average_bitrate
        } else {
            self.bitrate
        };
        (bits + 500) / 1000
    }

    pub fn bit_depth(&self) -> Option<u8> {
        if !self.lossless() {
            return None;
        }
        let raw_16_bit = u64::from(self.sample_rate) * 16 * 2;
        if raw_16_bit > 0 && u64::from(self.average_bitrate) > raw_16_bit {
            return Some(24);
        }
        match self.bitrate {
            TIER_24_BIT => Some(24),
            TIER_16_BIT => Some(16),
            _ => None,
        }
    }
}

/// Parses Soloist `--verbose` stderr/stdout lines for actual decoded audio stream details.
#[derive(Default)]
pub struct StreamLogReader {
    pending: LogStream,
    decoding: bool,
}

impl StreamLogReader {
    pub fn line(&mut self, line: &str) -> Option<LogStream> {
        let field = |key: &str| line.split_once(key).map(|(_, value)| value.trim());
        if let Some(uri) = field("track_uri: ") {
            self.pending = LogStream {
                uri: uri.to_owned(),
                ..LogStream::default()
            };
            self.decoding = false;
        } else if let Some(gain) = field("GainCalculator with loudness: ") {
            self.pending.gain_db = gain
                .split("dB")
                .next()
                .and_then(|db| db.trim().parse().ok());
        } else if let Some(rate) = field("average bitrate: ") {
            self.pending.average_bitrate = parse_leading_u32(rate).unwrap_or(0);
        } else if let Some((_, format)) = line
            .split_once("AudioRendererImpl")
            .and_then(|(_, rest)| rest.split_once("format ["))
        {
            self.pending.output = format.split(']').next().unwrap_or_default().to_owned();
        } else if let Some(codec) = field("codec: ") {
            self.pending.codec = codec.to_ascii_lowercase();
            self.pending.bitrate = 0;
            self.pending.sample_rate = 0;
            self.pending.sample_format.clear();
            self.decoding = true;
        } else if self.decoding {
            if let Some(rate) = field("sample rate: ") {
                self.pending.sample_rate = parse_leading_u32(rate)?;
                return Some(self.pending.clone());
            } else if let Some(format) = field("sample format: ") {
                self.pending.sample_format = format.to_owned();
                self.decoding = false;
                return Some(self.pending.clone());
            } else if let Some(rate) = field("bitrate: ") {
                self.pending.bitrate = parse_leading_u32(rate).unwrap_or(0);
            }
        }
        None
    }
}

fn parse_leading_u32(text: &str) -> Option<u32> {
    text.split_whitespace().next()?.parse().ok()
}

/// Scrubs API keys or sensitive tokens before any log line reaches disk.
pub fn redact_line(line: &str, api_key: Option<&str>) -> String {
    match api_key {
        Some(key) if !key.is_empty() => line.replace(key, "[redacted]"),
        _ => line.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_prefs_replaces_quality_and_keeps_other_keys() {
        let existing = "app.locale=\"en\"\naudio.play_bitrate_enumeration=3\n";
        let merged = merge_prefs(existing, AudioQuality::Lossless, LoudnessNormalization::Off);
        assert!(merged.contains("app.locale=\"en\"\n"));
        assert!(merged.contains("audio.play_bitrate_enumeration=5\n"));
        assert!(merged.contains("audio.play_bitrate_non_metered_enumeration=5\n"));
        assert!(merged.contains("audio.normalize_v2=false\n"));
        assert_eq!(
            merge_prefs(&merged, AudioQuality::Lossless, LoudnessNormalization::Off),
            merged
        );
    }

    #[test]
    fn parses_flac_and_vorbis_verbose_lines() {
        let mut reader = StreamLogReader::default();
        let lines = [
            "    track_uri: spotify:track:abc",
            "AudioRendererImpl 0x1 format [32-bit-float-pcm, 44100 Hz] driver [default]",
            "Create GainCalculator with loudness: -5.25dB, true peak: -1.0dB",
            "FileStreamer file average bitrate: 1655066",
            "    codec: flac",
            "    bitrate: 1400000 bits/s",
            "    sample rate: 44100 Hz",
            "    sample format: 32-bit-float-pcm",
        ];
        let streams: Vec<_> = lines.iter().filter_map(|line| reader.line(line)).collect();
        assert_eq!(streams.len(), 2);
        let mut info = StreamInfo::from_ws_quality("lossless", Some(24)).unwrap();
        info.merge_log_stream(&streams[1]);
        assert!(info.lossless);
        assert_eq!(info.label, "FLAC 24-bit / 44.1 kHz");
        assert_eq!(info.gain_db, Some(-5.25));
        assert_eq!(info.output_format.as_deref(), Some("32-bit-float-pcm, 44100 Hz"));
    }

    #[test]
    fn redacts_api_key_in_logs() {
        assert_eq!(
            redact_line("using key secret123 here", Some("secret123")),
            "using key [redacted] here"
        );
    }
}
