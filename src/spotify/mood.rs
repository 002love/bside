//! What happens in a song: its beat, how loud it is where, where it drops and what kind of song it
//! is. The page moves the background of the player with it.
//!
//! Both parts come from the internal services of Spotify's own apps, with the session's usual login
//! token: the audio analysis (sections, beats, and segments with their loudness) and the words
//! Spotify describes the song with. Neither is documented, so every part may be missing, and then
//! there is simply less to show.

use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use librespot_core::{SpotifyUri, error::ErrorKind, session::Session};
use librespot_protocol::extension_kind::ExtensionKind;
use serde::{Deserialize, Serialize};

use super::lyrics::{get_like_web_player, track_id_from_uri};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);

/// Time between two values of [`TrackMood::energy`].
pub const ENERGY_STEP_MS: u32 = 500;
/// So many decibels below the loud parts of the song there is no energy left.
const ENERGY_RANGE_DB: f32 = 12.0;

/// How sure Spotify has to be of the tempo. Below this, the beats are guesses.
const MIN_TEMPO_CONFIDENCE: f32 = 0.15;
/// Of faster beats only every second one counts, as one would nod along.
const FASTEST_BEAT_SECS: f32 = 0.41;

/// A part of the song is a drop if it gets this much louder there...
const DROP_JUMP_DB: f32 = 3.0;
/// ...and is about as loud as the song ever gets...
const DROP_BELOW_LOUD_DB: f32 = 4.0;
/// ...unless it is one of those recordings that are quiet all the way through.
const QUIET_SONG_DB: f32 = -20.0;
/// So far apart, or only the stronger one counts.
const DROPS_APART_SECS: f32 = 8.0;
/// How far from the start of its section the hit itself may be.
const HIT_REACH_SECS: f32 = 0.4;

/// What kind of song it is, for how the page should move with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MoodKind {
    Dance,
    Hard,
    Rap,
    Soft,
    /// Everything else, and whatever Spotify has no words for.
    Warm,
}

/// Where a song gets loud all at once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SongDrop {
    pub at_ms: u32,
    /// Since when it has been building up.
    pub quiet_from_ms: u32,
    /// From 0 to 100.
    pub power: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrackMood {
    pub track_uri: String,
    pub kind: MoodKind,
    /// Empty if the song has no steady beat.
    pub beats_ms: Vec<u32>,
    pub energy_step_ms: u32,
    /// From 0 to 100, compared with the loud parts of the same song.
    pub energy: Vec<u8>,
    pub drops: Vec<SongDrop>,
}

impl TrackMood {
    /// Nothing is known, so nothing moves.
    pub fn unknown(track_uri: impl Into<String>) -> Self {
        Self {
            track_uri: track_uri.into(),
            kind: MoodKind::Warm,
            beats_ms: Vec::new(),
            energy_step_ms: ENERGY_STEP_MS,
            energy: Vec::new(),
            drops: Vec::new(),
        }
    }
}

/// The parts of Spotify's audio analysis that matter here. Times are in seconds.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Analysis {
    track: AnalysisTrack,
    bars: Vec<Interval>,
    beats: Vec<Interval>,
    sections: Vec<Section>,
    segments: Vec<Segment>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct AnalysisTrack {
    duration: f32,
    tempo_confidence: f32,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Interval {
    start: f32,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Section {
    start: f32,
    loudness: f32,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Segment {
    start: f32,
    duration: f32,
    loudness_start: f32,
    loudness_max: f32,
    loudness_max_time: f32,
}

fn to_ms(secs: f32) -> u32 {
    (secs.max(0.0) * 1000.0).round() as u32
}

/// The loudest moment of every [`ENERGY_STEP_MS`], in decibels.
struct Loudness {
    peaks: Vec<f32>,
    /// What counts as loud in this song.
    loud: f32,
}

const SILENCE_DB: f32 = -60.0;
const STEP_SECS: f32 = ENERGY_STEP_MS as f32 / 1000.0;

impl Loudness {
    fn new(analysis: &Analysis) -> Option<Self> {
        let duration = analysis.track.duration;
        // Bound both the allocation and interpolation work for malformed metadata.
        if !(duration > 0.0 && duration < 86_400.0) || analysis.segments.is_empty() {
            return None;
        }
        let mut peaks = vec![SILENCE_DB; (duration / STEP_SECS).ceil() as usize];
        let mut raise = |secs: f32, db: f32| {
            if let Some(peak) = peaks.get_mut((secs.max(0.0) / STEP_SECS) as usize) {
                *peak = peak.max(db);
            }
        };
        for (index, segment) in analysis.segments.iter().enumerate() {
            if !(0.0..duration).contains(&segment.start) || segment.duration <= 0.0 {
                continue;
            }
            // It rises to its loudest moment, and falls to where the next segment begins.
            let peak_at = segment.loudness_max_time.clamp(0.0, segment.duration);
            let after = analysis
                .segments
                .get(index + 1)
                .map_or(SILENCE_DB, |next| next.loudness_start);
            raise(segment.start, segment.loudness_start);
            raise(segment.start + peak_at, segment.loudness_max);
            // A segment can last longer than a step.
            let first = (segment.start / STEP_SECS).ceil() as usize;
            let end = (segment.start + segment.duration).min(duration);
            for step in (first..).take_while(|&step| (step as f32) * STEP_SECS < end) {
                let secs = step as f32 * STEP_SECS - segment.start;
                let (from, to, share) = if secs <= peak_at {
                    (
                        segment.loudness_start,
                        segment.loudness_max,
                        secs / peak_at.max(0.001),
                    )
                } else {
                    let fall = (segment.duration - peak_at).max(0.001);
                    (segment.loudness_max, after, (secs - peak_at) / fall)
                };
                raise(step as f32 * STEP_SECS, from + (to - from) * share);
            }
        }
        if peaks.iter().all(|&db| db <= SILENCE_DB) {
            return None;
        }
        let mut sorted = peaks.clone();
        sorted.sort_by(f32::total_cmp);
        let loud = sorted[(sorted.len() * 85 / 100).min(sorted.len() - 1)];
        Some(Self { peaks, loud })
    }

    /// How loud it is on average between two moments.
    fn between(&self, from_secs: f32, to_secs: f32) -> f32 {
        let step = |secs: f32| ((secs / STEP_SECS).round().max(0.0) as usize).min(self.peaks.len());
        let part = &self.peaks[step(from_secs)..step(to_secs).max(step(from_secs))];
        if part.is_empty() {
            return SILENCE_DB;
        }
        part.iter().sum::<f32>() / part.len() as f32
    }

    /// Smoothed over about a bar, so that it says how loud the part is and not the single drum.
    fn energy(&self) -> Vec<u8> {
        (0..self.peaks.len())
            .map(|index| {
                let around =
                    &self.peaks[index.saturating_sub(1)..(index + 2).min(self.peaks.len())];
                let level = around.iter().sum::<f32>() / around.len() as f32;
                let share =
                    1.0 + (level - self.loud.max(SILENCE_DB + ENERGY_RANGE_DB)) / ENERGY_RANGE_DB;
                (share.clamp(0.0, 1.0) * 100.0).round() as u8
            })
            .collect()
    }
}

fn find_drops(analysis: &Analysis, loudness: &Loudness) -> Vec<SongDrop> {
    if loudness.loud < QUIET_SONG_DB {
        return Vec::new();
    }
    // The start of a section is right about the time, and the loudness about what happens there.
    let mut found: Vec<(f32, SongDrop)> = Vec::new();
    for pair in analysis.sections.windows(2) {
        let (last, section) = (&pair[0], &pair[1]);
        let start = section.start;
        if analysis.track.duration - start < 10.0 {
            continue;
        }
        let after = loudness.between(start + 0.25, start + 8.0);
        if after < loudness.loud - DROP_BELOW_LOUD_DB {
            continue;
        }
        let jumps: Vec<(f32, f32)> = [2.0, 4.0, 8.0, 16.0]
            .into_iter()
            .filter(|&secs| secs <= start)
            .map(|secs| (secs, after - loudness.between(start - secs, start - 0.25)))
            .collect();
        let sudden = jumps.iter().map(|&(_, jump)| jump).fold(0.0, f32::max);
        // A chorus after a verse with loud drums only shows in the sections as a whole.
        let jump = sudden.max(section.loudness - last.loudness);
        if jump < DROP_JUMP_DB {
            continue;
        }
        let quiet_secs = jumps
            .iter()
            .rev()
            .find(|&&(_, jump)| sudden >= DROP_JUMP_DB && jump >= sudden * 0.7)
            .map_or(4.0, |&(secs, _)| secs);
        let hit = analysis
            .segments
            .iter()
            .filter(|segment| (segment.start - start).abs() <= HIT_REACH_SECS)
            .max_by(|a, b| {
                // The hardest one, and of similar ones the closest.
                let weight = |segment: &Segment| {
                    let off = (segment.start - start).abs() / HIT_REACH_SECS;
                    (segment.loudness_max - segment.loudness_start) * (1.0 - 0.5 * off)
                };
                weight(a).total_cmp(&weight(b))
            })
            .map_or(start, |segment| segment.start);
        let drop = SongDrop {
            at_ms: to_ms(hit),
            quiet_from_ms: to_ms(hit - quiet_secs),
            power: (30.0 + 10.0 * (jump - DROP_JUMP_DB)).clamp(30.0, 100.0) as u8,
        };
        match found.last_mut() {
            Some((last_hit, last)) if hit - *last_hit < DROPS_APART_SECS => {
                if drop.power > last.power {
                    (*last_hit, *last) = (hit, drop);
                }
            }
            _ => found.push((hit, drop)),
        }
    }
    found.into_iter().map(|(_, drop)| drop).collect()
}

fn find_beats(analysis: &Analysis) -> Vec<u32> {
    let beats = &analysis.beats;
    if analysis.track.tempo_confidence < MIN_TEMPO_CONFIDENCE || beats.len() < 16 {
        return Vec::new();
    }
    let mut gaps: Vec<f32> = beats
        .windows(2)
        .map(|pair| pair[1].start - pair[0].start)
        .collect();
    gaps.sort_by(f32::total_cmp);
    let (skip, step) = if gaps[gaps.len() / 2] < FASTEST_BEAT_SECS {
        // The half on which most bars begin.
        let begins_bar = |beat: &Interval| {
            let next = analysis
                .bars
                .partition_point(|bar| bar.start < beat.start - 0.05);
            analysis
                .bars
                .get(next)
                .is_some_and(|bar| bar.start < beat.start + 0.05)
        };
        let bars_in = |skip: usize| {
            beats
                .iter()
                .skip(skip)
                .step_by(2)
                .filter(|beat| begins_bar(beat))
                .count()
        };
        (usize::from(bars_in(1) > bars_in(0)), 2)
    } else {
        (0, 1)
    };
    let mut times: Vec<u32> = beats
        .iter()
        .skip(skip)
        .step_by(step)
        .map(|b| to_ms(b.start))
        .collect();
    times.sort_unstable();
    times.dedup();
    times
}

/// Reads Spotify's audio analysis.
fn parse_analysis(track_uri: &str, body: &[u8]) -> Result<TrackMood> {
    let analysis: Analysis =
        serde_json::from_slice(body).context("Could not read Spotify's audio analysis")?;
    let mut mood = TrackMood::unknown(track_uri);
    if let Some(loudness) = Loudness::new(&analysis) {
        mood.beats_ms = find_beats(&analysis);
        mood.energy = loudness.energy();
        mood.drops = find_drops(&analysis, &loudness);
    }
    Ok(mood)
}

/// Words that decide for a kind. They are looked for as whole words, so "bass" is not in
/// "bassoon", but "house" is in "electro house".
const KIND_WORDS: [(MoodKind, &[&str]); 4] = [
    (
        MoodKind::Dance,
        &[
            "bass",
            "breakbeat",
            "club",
            "dance",
            "disco",
            "dnb",
            "dubstep",
            "edm",
            "electro",
            "electronic",
            "electronica",
            "eurodance",
            "hardstyle",
            "house",
            "jungle",
            "party",
            "rave",
            "techno",
            "trance",
        ],
    ),
    (
        MoodKind::Hard,
        &[
            "aggressive",
            "angry",
            "emo",
            "grunge",
            "hardcore",
            "heavy",
            "industrial",
            "metal",
            "metalcore",
            "punk",
            "rock",
            "screamo",
            "thrash",
        ],
    ),
    (
        MoodKind::Rap,
        &[
            "bars", "drill", "gangsta", "gangster", "grime", "hip-hop", "hip", "phonk", "rap",
            "trap",
        ],
    ),
    (
        MoodKind::Soft,
        &[
            "acoustic",
            "ambient",
            "ballad",
            "calm",
            "calming",
            "chill",
            "classical",
            "emotional",
            "folk",
            "instrumental",
            "lullaby",
            "meditation",
            "melancholy",
            "mellow",
            "peaceful",
            "piano",
            "quiet",
            "relaxing",
            "romantic",
            "sad",
            "sleep",
            "slow",
            "soft",
            "study",
        ],
    ),
];

impl MoodKind {
    /// The kind most of the weight of the words is on.
    pub fn from_words<'a>(words: impl IntoIterator<Item = (&'a str, f32)>) -> Self {
        let mut weights = [0.0_f32; KIND_WORDS.len()];
        for (text, weight) in words {
            let text = text.to_lowercase();
            for (index, (_, known)) in KIND_WORDS.iter().enumerate() {
                let mut parts = text.split([' ', '-', '/', '&']).chain([text.as_str()]);
                if parts.any(|part| known.contains(&part)) {
                    weights[index] += weight.clamp(0.0, 1.0);
                }
            }
        }
        let (best, weight) = weights
            .into_iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap_or_default();
        // One word alone, and a weak one, says little.
        if weight >= 0.5 {
            KIND_WORDS[best].0
        } else {
            MoodKind::Warm
        }
    }
}

/// Reads the words of a song: `{ repeated 1: { 1: word, 2: weight as float } }`.
fn parse_descriptors(body: &[u8]) -> Result<Vec<(String, f32)>> {
    use protobuf::CodedInputStream;
    const WORD: u32 = 1 << 3 | 2;
    const WEIGHT: u32 = 2 << 3 | 5;

    let mut words = Vec::new();
    let mut input = CodedInputStream::from_bytes(body);
    while let Some(tag) = input.read_raw_tag_or_eof()? {
        if tag != WORD {
            skip(&mut input, tag)?;
            continue;
        }
        let entry = input.read_bytes()?;
        let mut fields = CodedInputStream::from_bytes(&entry);
        let (mut word, mut weight) = (None, 0.0);
        while let Some(tag) = fields.read_raw_tag_or_eof()? {
            match tag {
                WORD => word = Some(fields.read_string()?),
                WEIGHT => weight = fields.read_float()?,
                other => skip(&mut fields, other)?,
            }
        }
        words.extend(word.map(|word| (word, weight)));
    }
    Ok(words)
}

fn skip(input: &mut protobuf::CodedInputStream<'_>, tag: u32) -> Result<()> {
    let wire =
        protobuf::rt::WireType::new(tag & 7).ok_or_else(|| anyhow!("not a protobuf message"))?;
    Ok(input.skip_field(wire)?)
}

async fn fetch_kind(session: &Session, track_uri: &str) -> Result<MoodKind> {
    let uri = SpotifyUri::from_uri(track_uri)?;
    let body = session
        .spclient()
        .get_metadata(ExtensionKind::TRACK_DESCRIPTOR, &uri)
        .await?;
    let words = parse_descriptors(&body)?;
    Ok(MoodKind::from_words(
        words.iter().map(|(word, weight)| (word.as_str(), *weight)),
    ))
}

/// Asks Spotify what happens in a song. Without words for it there is still its loudness.
pub async fn fetch_track_mood(session: &Session, track_uri: &str) -> Result<TrackMood> {
    let track_id = track_id_from_uri(track_uri).ok_or_else(|| anyhow!("Not a track"))?;
    let path = format!("/audio-attributes/v1/audio-analysis/{track_id}?format=json");
    let (analysis, kind) = tokio::join!(
        get_like_web_player(session, &path, REQUEST_TIMEOUT),
        tokio::time::timeout(REQUEST_TIMEOUT, fetch_kind(session, track_uri)),
    );
    let bytes = match analysis {
        Ok(bytes) if bytes.is_empty() => return Ok(TrackMood::unknown(track_uri)),
        Err(err) if err.kind == ErrorKind::NotFound => return Ok(TrackMood::unknown(track_uri)),
        other => other?,
    };
    let mut mood = parse_analysis(track_uri, &bytes)?;
    if let Ok(Ok(kind)) = kind {
        mood.kind = kind;
    }
    Ok(mood)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const URI: &str = "spotify:track:4cOdK2wGLETKBW3PvgPWqT";

    /// A song out of parts, each with its length in seconds and how loud its beats are. A beat is
    /// half a second long, and a bar four of them.
    fn song(parts: &[(f32, f32)]) -> Value {
        let (mut sections, mut segments) = (Vec::new(), Vec::new());
        let mut at = 0.0;
        for &(secs, db) in parts {
            sections.push(json!({ "start": at, "duration": secs, "loudness": db - 3.0 }));
            for beat in 0..(secs / 0.5) as i32 {
                segments.push(json!({
                    "start": at + beat as f32 * 0.5,
                    "duration": 0.5,
                    "loudness_start": db - 20.0,
                    "loudness_max": db,
                    "loudness_max_time": 0.03,
                }));
            }
            at += secs;
        }
        let every = |gap: f32| -> Vec<Value> {
            (0..(at / gap) as i32)
                .map(|n| json!({ "start": n as f32 * gap }))
                .collect()
        };
        json!({
            "track": { "duration": at, "tempo_confidence": 0.8 },
            "bars": every(2.0),
            "beats": every(0.5),
            "sections": sections,
            "segments": segments,
        })
    }

    fn read(song: &Value) -> TrackMood {
        parse_analysis(URI, song.to_string().as_bytes()).expect("an analysis")
    }

    #[test]
    fn a_drop_is_where_a_quiet_part_ends_in_a_loud_one() {
        let mood = read(&song(&[
            (30.0, -5.0),
            (16.0, -14.0),
            (40.0, -4.0),
            (20.0, -5.0),
        ]));
        assert_eq!(mood.drops.len(), 1);
        let drop = &mood.drops[0];
        assert_eq!((drop.at_ms, drop.quiet_from_ms), (46_000, 30_000));
        assert!(drop.power > 90, "{}", drop.power);
    }

    #[test]
    fn a_hit_a_little_off_its_section_is_found() {
        let mut song = song(&[(30.0, -5.0), (16.0, -14.0), (40.0, -4.0)]);
        song["sections"][2]["start"] = json!(46.2);
        assert_eq!(read(&song).drops[0].at_ms, 46_000);
    }

    #[test]
    fn small_steps_quiet_songs_and_louder_verses_are_no_drops() {
        for parts in [
            [(30.0, -5.0), (30.0, -4.0), (30.0, -5.5)],
            [(30.0, -40.0), (30.0, -50.0), (30.0, -38.0)],
            // Louder than before, but the song has much louder parts.
            [(30.0, -30.0), (30.0, -16.0), (60.0, -15.0)],
        ] {
            let mut song = song(&parts);
            // The last one gets its loud part only at the very end.
            if parts[2].0 > 30.0 {
                for segment in song["segments"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .skip(200)
                {
                    segment["loudness_max"] = json!(-3.0);
                }
            }
            assert_eq!(read(&song).drops, [], "{parts:?}");
        }
    }

    #[test]
    fn of_two_drops_close_together_the_stronger_one_stays() {
        let mood = read(&song(&[
            (30.0, -9.0),
            (4.0, -4.5),
            (2.0, -30.0),
            (40.0, -4.0),
        ]));
        assert_eq!(
            mood.drops.iter().map(|drop| drop.at_ms).collect::<Vec<_>>(),
            [36_000]
        );
    }

    #[test]
    fn energy_is_compared_with_the_loud_parts_of_the_same_song() {
        for loud in [-4.0, -30.0] {
            let mood = read(&song(&[
                (30.0, loud),
                (30.0, loud - 6.0),
                (30.0, loud - 40.0),
            ]));
            let at = |secs: usize| mood.energy[secs * 2];
            assert_eq!((at(10), at(45), at(75)), (100, 50, 0));
        }
    }

    #[test]
    fn beats_need_a_steady_tempo_and_fast_ones_are_halved_on_the_bar() {
        let mut fast = song(&[(60.0, -5.0)]);
        assert_eq!(read(&fast).beats_ms[..3], [0, 500, 1000]);

        // 171 beats a minute, with the first one before the first bar.
        fast["beats"] = (0..170)
            .map(|n| json!({ "start": n as f32 * 0.35 }))
            .collect();
        fast["bars"] = (0..42)
            .map(|n| json!({ "start": 0.35 + n as f32 * 1.4 }))
            .collect();
        assert_eq!(read(&fast).beats_ms[..3], [350, 1050, 1750]);

        fast["track"]["tempo_confidence"] = json!(0.05);
        assert_eq!(read(&fast).beats_ms, [0_u32; 0]);
    }

    #[test]
    fn what_is_missing_leaves_the_rest_alone() {
        let mut song = song(&[(30.0, -5.0), (16.0, -14.0), (40.0, -4.0)]);
        song.as_object_mut().unwrap().remove("bars");
        song.as_object_mut().unwrap().remove("sections");
        let mood = read(&song);
        assert!(mood.drops.is_empty() && !mood.beats_ms.is_empty() && !mood.energy.is_empty());
        assert_eq!(read(&json!({})), TrackMood::unknown(URI));
        assert!(parse_analysis(URI, b"nope").is_err());
    }

    #[test]
    fn silent_or_broken_segments_cannot_create_a_beat() {
        let silent = song(&[(30.0, -70.0)]);
        assert_eq!(read(&silent), TrackMood::unknown(URI));
        let broken = json!({
            "track": {"duration": 12.0},
            "segments": [{"start": 2.0, "duration": -1.0}, {"start": 24.0, "duration": 1.0}]
        });
        assert_eq!(read(&broken), TrackMood::unknown(URI));
        let long = json!({
            "track": {"duration": 12.0},
            "segments": [{"duration": 1e15, "loudness_max": -4.0, "loudness_start": -8.0}]
        });
        assert_eq!(read(&long).energy.len(), 24);
    }

    #[test]
    fn words_say_what_kind_of_song_it_is() {
        for (words, kind) in [
            (
                &[("edm", 0.96), ("electro house", 0.84), ("party", 0.7)][..],
                MoodKind::Dance,
            ),
            (
                &[("pop", 0.86), ("sad", 0.83), ("slow", 0.75), ("rock", 0.8)],
                MoodKind::Soft,
            ),
            (&[("Hip Hop", 0.9), ("aggressive", 0.6)], MoodKind::Rap),
            (&[("post-punk", 0.87), ("new wave", 0.58)], MoodKind::Hard),
            (&[("pop", 0.9), ("bassoon", 0.9)], MoodKind::Warm),
            (&[("sad", 0.2)], MoodKind::Warm),
            (&[], MoodKind::Warm),
        ] {
            assert_eq!(
                MoodKind::from_words(words.iter().copied()),
                kind,
                "{words:?}"
            );
        }
    }

    #[test]
    fn descriptors_are_read_from_their_protobuf() {
        use protobuf::CodedOutputStream;
        let mut entry = Vec::new();
        {
            let mut out = CodedOutputStream::vec(&mut entry);
            out.write_string(1, "edm").unwrap();
            out.write_float(2, 0.96).unwrap();
            out.write_bytes(3, &[1]).unwrap();
            out.write_string(5, "EDM").unwrap();
            out.flush().unwrap();
        }
        let mut body = Vec::new();
        {
            let mut out = CodedOutputStream::vec(&mut body);
            out.write_bytes(1, &entry).unwrap();
            out.write_uint32(7, 3).unwrap();
            out.write_bytes(1, &entry).unwrap();
            out.flush().unwrap();
        }
        let word = ("edm".to_string(), 0.96);
        assert_eq!(parse_descriptors(&body).unwrap(), [word.clone(), word]);
        assert!(parse_descriptors(b"\xff\xff").is_err());
    }

    /// `BSIDE_ANALYSIS_DIR=… cargo test -- --ignored real_songs --nocapture` with answers saved
    /// from Spotify. They are not in the repository, because they are not ours.
    #[test]
    #[ignore = "needs answers saved from Spotify"]
    fn real_songs() {
        let dir = std::env::var("BSIDE_ANALYSIS_DIR").expect("BSIDE_ANALYSIS_DIR");
        let mut files: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|f| f.unwrap().path())
            .collect();
        files.sort();
        for file in files {
            let mood = parse_analysis(URI, &std::fs::read(&file).unwrap()).unwrap();
            println!(
                "{} beats {}",
                file.file_stem().unwrap().display(),
                mood.beats_ms.len()
            );
            for drop in mood.drops {
                println!(
                    "  {:>7.1} from {:>7.1} power {}",
                    drop.at_ms as f32 / 1000.0,
                    drop.quiet_from_ms as f32 / 1000.0,
                    drop.power
                );
            }
        }
    }
}
