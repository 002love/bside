//! What happens in a song: which drum is hit when, which notes stand out, how the harmony moves, how
//! loud it is where, where a new part hits and what kind of song it is. The page moves the
//! background of the player with it.
//!
//! Both sources are internal services of Spotify's own apps, asked with the session's usual login
//! token: the audio analysis (rhythm, beats, sections, and segments with their loudness, notes and
//! sound) and the words Spotify describes the song with. Neither is documented, so every part may
//! be missing, and then there is simply less to show.

mod analysis;
mod bars;
mod groove;
mod hits;
mod landing;
mod melody;
mod parts;

use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use librespot_core::{SpotifyUri, error::ErrorKind, session::Session};
use librespot_protocol::extension_kind::ExtensionKind;
use serde::Serialize;

use self::{analysis::Song, groove::Groove};
use super::lyrics::{get_like_web_player, track_id_from_uri};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);

/// Time between two values of [`TrackMood::energy`] and [`TrackMood::wall`].
pub const ENERGY_STEP_MS: u32 = (parts::STEP_SECS * 1000.0) as u32;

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

/// Where a new part of the song hits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SongDrop {
    pub at_ms: u32,
    /// Since when it has been building up. The same moment if it comes out of nowhere.
    pub quiet_from_ms: u32,
    /// From 0 to 100. Below about 50 the song only opens up, as with many a chorus.
    pub power: u8,
}

/// Times are in milliseconds, everything else goes from 0 to 100.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrackMood {
    pub track_uri: String,
    pub kind: MoodKind,
    /// Empty if the song has no steady beat.
    pub beats_ms: Vec<u32>,
    /// When a drum is hit, and how hard: the low one, and the one that cracks.
    pub kicks: Vec<(u32, u8)>,
    pub snares: Vec<(u32, u8)>,
    /// When a note stands out, which one from 0 for C to 11 for B, and how much.
    pub notes: Vec<(u32, u8, u8)>,
    /// When the harmony changes, and to which of the song's own four, from 0.
    pub chords: Vec<(u32, u8)>,
    pub energy_step_ms: u32,
    /// Compared with the loud parts of the same song.
    pub energy: Vec<u8>,
    /// How much of a wall of sound it is. Empty if it never is one.
    pub wall: Vec<u8>,
    pub drops: Vec<SongDrop>,
}

impl TrackMood {
    /// Nothing is known, so nothing moves.
    pub fn unknown(track_uri: impl Into<String>) -> Self {
        Self {
            track_uri: track_uri.into(),
            kind: MoodKind::Warm,
            beats_ms: Vec::new(),
            kicks: Vec::new(),
            snares: Vec::new(),
            notes: Vec::new(),
            chords: Vec::new(),
            energy_step_ms: ENERGY_STEP_MS,
            energy: Vec::new(),
            wall: Vec::new(),
            drops: Vec::new(),
        }
    }
}

fn to_ms(secs: f32) -> u32 {
    (secs.max(0.0) * 1000.0).round() as u32
}

fn to_percent(share: f32) -> u8 {
    (share.clamp(0.0, 1.0) * 100.0).round() as u8
}

/// Reads Spotify's audio analysis. The words for a song say `kind`, its drums have the last word.
fn parse_analysis(track_uri: &str, body: &[u8], kind: MoodKind) -> Result<TrackMood> {
    let analysis =
        serde_json::from_slice(body).context("Could not read Spotify's audio analysis")?;
    let mut mood = TrackMood {
        kind,
        ..TrackMood::unknown(track_uri)
    };
    let Some(song) = Song::new(analysis) else {
        return Ok(mood);
    };
    let beats = hits::find_beats(&song);
    let drums = hits::find_drums(&song);
    let groove = groove::find_groove(&song, &beats);
    let energy = parts::energy(&song);
    // In a soft song nothing is hit, so a sad one with a band is not soft.
    if kind == MoodKind::Soft && groove.as_ref().is_some_and(Groove::has_drums) {
        mood.kind = MoodKind::Warm;
    }
    let mut entries = parts::find_entries(&song, &drums);
    let (mut kicks, snares) = match groove {
        Some(groove) => {
            let first_hits = parts::first_hits(&entries, &drums);
            (hits::with(groove.kicks(), &first_hits), groove.snares())
        }
        None => (drums.kicks.clone(), drums.snares.clone()),
    };
    // Where the song lands is known much better than where its parts start.
    if let Some(landings) = landing::find_landings(&song, &kicks, &snares, &energy) {
        entries = parts::entries_at(&song, &kicks, &landings);
        kicks = hits::with(kicks, &parts::first_hits(&entries, &drums));
    }
    mood.drops = entries
        .into_iter()
        .map(|entry| SongDrop {
            at_ms: to_ms(entry.at),
            quiet_from_ms: to_ms(entry.quiet_from),
            power: entry.power(),
        })
        .collect();
    let hits = |hits: Vec<hits::Hit>| -> Vec<(u32, u8)> {
        hits.into_iter()
            .map(|(at, power)| (to_ms(at), to_percent(power)))
            .collect()
    };
    mood.kicks = hits(kicks);
    mood.snares = hits(snares);
    mood.notes = melody::find_notes(&song)
        .into_iter()
        .map(|note| (to_ms(note.at), note.name, to_percent(note.power)))
        .collect();
    mood.chords = melody::find_chords(&song, &beats)
        .into_iter()
        .map(|(at, chord)| (to_ms(at), chord))
        .collect();
    mood.beats_ms = beats.into_iter().map(to_ms).collect();
    mood.energy = energy.into_iter().map(to_percent).collect();
    let wall: Vec<u8> = parts::wall(&song).into_iter().map(to_percent).collect();
    if wall.iter().any(|&share| share > 0) {
        mood.wall = wall;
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
    let kind = kind.ok().and_then(Result::ok).unwrap_or(MoodKind::Warm);
    parse_analysis(track_uri, &bytes, kind)
}

#[cfg(test)]
mod tests {
    use super::{analysis::tests::pack_rhythm, *};
    use serde_json::{Value, json};

    const URI: &str = "spotify:track:4cOdK2wGLETKBW3PvgPWqT";

    /// A few bars of a song, two seconds each: four beats and four chords to go around in.
    #[derive(Clone, Copy)]
    struct Part {
        bars: usize,
        db: f32,
        has_drums: bool,
        /// Guitars that never let go, instead of sounds that start and fade.
        is_wall: bool,
        /// Only the low drum, on everything that can be hit.
        is_fill: bool,
    }

    const fn part(bars: usize, db: f32) -> Part {
        Part {
            bars,
            db,
            has_drums: true,
            is_wall: false,
            is_fill: false,
        }
    }

    const fn quiet(bars: usize, db: f32) -> Part {
        Part {
            has_drums: false,
            ..part(bars, db)
        }
    }

    /// The analysis of a song made of parts, as Spotify would send it. With drums there is a kick
    /// on the first and third beat, a snare on the others and a hi-hat between them all.
    fn song(parts: &[Part]) -> Value {
        const CHORDS: [usize; 4] = [0, 9, 5, 7];
        let (mut sections, mut segments) = (Vec::new(), Vec::new());
        let mut rhythm = vec![Vec::new(); 8];
        let mut bar = 0;
        for part in parts {
            sections.push(json!({ "start": bar as f32 * 2.0 }));
            for beat in bar * 4..(bar + part.bars) * 4 {
                let at = beat as f32 * 0.5;
                let is_kick = beat % 2 == 0 || part.is_fill;
                if part.has_drums {
                    let rows = if is_kick { 0..2 } else { 1..8 };
                    rhythm[rows].iter_mut().for_each(|row| row.push(at));
                    let between = if part.is_fill { 0..2 } else { 6..8 };
                    rhythm[between]
                        .iter_mut()
                        .for_each(|row| row.push(at + 0.25));
                }
                let chord = CHORDS[beat / 4 % 4];
                let third = [chord, (chord + 4) % 12, (chord + 7) % 12];
                let noise = if part.has_drums { 0.3 } else { 0.05 };
                let pitches: Vec<f32> = (0..12)
                    .map(|note| if third.contains(&note) { 1.0 } else { noise })
                    .collect();
                let bright = if part.is_wall { 90.0 } else { part.db };
                // How a kick and a snare differ from a chord.
                let (deep, sharp) = match (part.has_drums, is_kick) {
                    (true, true) => (-60.0, -30.0),
                    (true, false) => (20.0, 20.0),
                    _ => (0.0, 0.0),
                };
                segments.push(json!({
                    "start": (at - 0.016).max(0.0),
                    "duration": 0.5,
                    "confidence": 0.9,
                    "loudness_start": part.db - if part.is_wall { 3.0 } else { 15.0 },
                    "loudness_max": part.db,
                    "loudness_max_time": 0.03,
                    "pitches": pitches,
                    "timbre": [part.db + 60.0, bright, deep, 0, sharp, 0, 0, 0, 0, 0, 0, 0],
                }));
            }
            bar += part.bars;
        }
        let end = bar as f32 * 2.0;
        let every = |gap: f32| -> Vec<Value> {
            (0..(end / gap) as i32)
                .map(|n| json!({ "start": n as f32 * gap }))
                .collect()
        };
        json!({
            "track": {
                "duration": end,
                "tempo_confidence": 0.8,
                "rhythmstring": pack_rhythm(&rhythm),
            },
            "beats": every(0.5),
            "tatums": every(0.25),
            "sections": sections,
            "segments": segments,
        })
    }

    fn read(song: &Value) -> TrackMood {
        parse_analysis(URI, song.to_string().as_bytes(), MoodKind::Warm).expect("an analysis")
    }

    /// How many of some moments have something within a hundredth of a second.
    fn found(hits: &[(u32, u8)], times: impl Iterator<Item = u32> + Clone) -> f32 {
        let near = |at: u32| hits.iter().any(|hit| hit.0.abs_diff(at) <= 10);
        times.clone().filter(|&at| near(at)).count() as f32 / times.count() as f32
    }

    #[test]
    fn drums_are_found_where_they_are_hit() {
        let mood = read(&song(&[part(16, -6.0), quiet(4, -14.0), part(16, -6.0)]));
        let loud = |at: &u32| !(32_000..40_000).contains(at);
        let times = |from: usize| (from as u32..72_000).step_by(1_000).filter(loud);
        // Next to the break and at the end, the bars around have no drums and speak against some.
        let inside = |at: &u32| !(24_000..48_000).contains(at) && *at < 70_000;
        assert_eq!(found(&mood.kicks, times(0).filter(inside)), 1.0);
        assert_eq!(found(&mood.snares, times(500).filter(inside)), 1.0);
        assert!(found(&mood.kicks, times(0)) > 0.85 && found(&mood.snares, times(500)) > 0.85);
        // But not against the first one after the break.
        assert_eq!(found(&mood.kicks, std::iter::once(40_000)), 1.0);
        // The hi-hat is neither of them, and in the break there are only chords.
        for hits in [&mood.kicks, &mood.snares] {
            assert!(found(hits, (250..72_000).step_by(500)) < 0.01);
        }
        assert_eq!(found(&mood.kicks, (33_000..39_000).step_by(500)), 0.0);
        // A snare is the harder one of the two.
        let power = |ms: u32| {
            mood.snares
                .iter()
                .find(|hit| hit.0.abs_diff(ms) <= 10)
                .map(|hit| hit.1)
        };
        assert!(power(10_000) < power(10_500), "{:?}", power(10_000));
        assert!(
            mood.kicks
                .iter()
                .chain(&mood.snares)
                .all(|hit| hit.1 <= 100)
        );
    }

    #[test]
    fn a_soft_song_with_drums_is_warm() {
        let kind_of = |parts: &[Part], kind| {
            let song = song(parts).to_string();
            parse_analysis(URI, song.as_bytes(), kind).unwrap().kind
        };
        let band = [quiet(8, -14.0), part(16, -8.0)];
        assert_eq!(kind_of(&band, MoodKind::Soft), MoodKind::Warm);
        assert_eq!(kind_of(&band, MoodKind::Rap), MoodKind::Rap);
        assert_eq!(kind_of(&[quiet(24, -14.0)], MoodKind::Soft), MoodKind::Soft);
    }

    #[test]
    fn a_drop_is_where_a_quiet_part_ends_in_a_loud_one() {
        let parts = [
            part(15, -5.0),
            quiet(8, -14.0),
            part(20, -4.0),
            part(10, -5.0),
        ];
        let mood = read(&song(&parts));
        assert_eq!(mood.drops.len(), 1, "{:?}", mood.drops);
        let drop = &mood.drops[0];
        assert!(drop.at_ms.abs_diff(46_000) < 40 && drop.quiet_from_ms == 30_000);
        assert!(drop.power > 90, "{}", drop.power);

        // The section is a little late, the hit is not.
        let mut late = song(&parts);
        late["sections"][2]["start"] = json!(46.2);
        assert_eq!(read(&late).drops[0].at_ms, drop.at_ms);
        // Neither is it when Spotify starts the section some beats away from it.
        for section in [45.0, 47.0] {
            late["sections"][2]["start"] = json!(section);
            assert_eq!(read(&late).drops[0].at_ms, drop.at_ms, "{section}");
        }
    }

    #[test]
    fn a_fill_is_no_drop() {
        let fill = Part {
            is_fill: true,
            ..part(1, -5.0)
        };
        let song = song(&[part(16, -5.0), quiet(7, -14.0), fill, part(28, -4.0)]);
        let drops = read(&song).drops;
        let is_on_it = |drop: &SongDrop| drop.at_ms.abs_diff(46_000) < 1_500 && drop.power >= 45;
        assert!(!drops.iter().any(is_on_it), "{drops:?}");
    }

    #[test]
    fn a_louder_part_with_the_same_drums_hits_less() {
        let mood = read(&song(&[part(16, -9.0), part(16, -5.5), part(16, -9.0)]));
        assert_eq!(mood.drops.len(), 1, "{:?}", mood.drops);
        let drop = &mood.drops[0];
        assert!(drop.at_ms.abs_diff(32_000) < 40);
        assert!((20..65).contains(&drop.power), "{}", drop.power);
    }

    #[test]
    fn small_steps_and_quiet_songs_have_no_drops() {
        for parts in [
            [part(15, -5.0), part(15, -4.0), part(15, -5.5)],
            [part(15, -40.0), part(15, -50.0), part(15, -38.0)],
            // Louder than before, but the song has much louder parts.
            [part(5, -30.0), part(10, -16.0), part(1, -15.0)],
        ] {
            let mut parts = parts.to_vec();
            if parts[1].db == -16.0 {
                parts.push(part(30, -5.0));
            }
            let drops = read(&song(&parts)).drops;
            assert!(!drops.iter().any(|drop| drop.at_ms < 31_000), "{drops:?}");
        }
    }

    #[test]
    fn energy_is_compared_with_the_loud_parts_of_the_same_song() {
        for loud in [-6.0, -30.0] {
            let mood = read(&song(&[
                part(15, loud),
                part(15, loud - 6.0),
                part(15, loud - 40.0),
            ]));
            assert_eq!(mood.energy.len(), 90_000 / ENERGY_STEP_MS as usize);
            let around = |secs: usize| {
                let from = secs * 1_000 / ENERGY_STEP_MS as usize;
                mood.energy[from..from + 10]
                    .iter()
                    .map(|&e| u32::from(e))
                    .sum::<u32>()
                    / 10
            };
            assert!(around(10) > 85 && around(75) == 0);
            assert!((35..65).contains(&around(45)), "{}", around(45));
        }
    }

    #[test]
    fn guitars_that_never_let_go_are_a_wall() {
        let chorus = Part {
            is_wall: true,
            ..part(10, -5.0)
        };
        let mood = read(&song(&[part(10, -9.0), chorus, part(10, -9.0)]));
        let at = |secs: usize| mood.wall[secs * 1_000 / ENERGY_STEP_MS as usize];
        assert_eq!((at(10), at(30), at(50)), (0, 100, 0));
        assert_eq!(read(&song(&[part(20, -5.0)])).wall, [0_u8; 0]);
    }

    #[test]
    fn beats_are_only_shown_when_the_song_follows_them() {
        let steady = song(&[part(30, -5.0)]);
        assert_eq!(read(&steady).beats_ms[..3], [0, 500, 1000]);

        // The kick is always between two of them, so they are off by half of one.
        let mut off = steady.clone();
        off["beats"] = (0..119)
            .map(|n| json!({ "start": 0.25 + n as f32 * 0.5 }))
            .collect();
        let mut rhythm = vec![Vec::new(); 8];
        rhythm[0] = (0..120).map(|n| n as f32 * 0.5).collect();
        rhythm[7] = (0..240).map(|n| n as f32 * 0.25).collect();
        off["track"]["rhythmstring"] = json!(pack_rhythm(&rhythm));
        assert_eq!(read(&off).beats_ms[..3], [0, 500, 1000]);

        // What starts anywhere follows no beat.
        let mut free = steady.clone();
        rhythm[7] = (0..200).map(|n| n as f32 * 0.29).collect();
        free["track"]["rhythmstring"] = json!(pack_rhythm(&rhythm));
        assert_eq!(read(&free).beats_ms, [0_u32; 0]);

        // Without the rhythm there is only Spotify's own word for it.
        let mut unsure = steady;
        unsure["track"]["rhythmstring"] = json!("");
        assert_eq!(read(&unsure).beats_ms[..3], [0, 500, 1000]);
        unsure["track"]["tempo_confidence"] = json!(0.05);
        assert_eq!(read(&unsure).beats_ms, [0_u32; 0]);
    }

    #[test]
    fn the_same_chord_always_has_the_same_number() {
        let mood = read(&song(&[part(32, -6.0)]));
        // A new one with every bar, and the first four again and again.
        assert_eq!(mood.chords.len(), 32);
        for (bar, &(at, chord)) in mood.chords.iter().enumerate() {
            assert!(at.abs_diff(bar as u32 * 2_000) <= 500, "bar {bar} at {at}");
            assert_eq!(chord, mood.chords[bar % 4].1);
        }
        let mut names: Vec<u8> = mood.chords[..4].iter().map(|chord| chord.1).collect();
        names.sort_unstable();
        assert_eq!(names, [0, 1, 2, 3]);
    }

    #[test]
    fn notes_of_a_solo_are_named_and_held_ones_are_struck_once() {
        const TUNE: [Option<usize>; 6] = [Some(4), Some(7), None, Some(11), Some(7), None];
        let mut solo = song(&[quiet(6, -8.0)]);
        let mut last = 0;
        for (index, segment) in solo["segments"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            // Without a new one, the last one goes on and fades.
            let struck = TUNE[index % TUNE.len()];
            last = struck.unwrap_or(last);
            let pitches: Vec<f32> = (0..12)
                .map(|note| if note == last { 1.0 } else { 0.08 })
                .collect();
            segment["pitches"] = json!(pitches);
            if struck.is_none() {
                segment["loudness_start"] = json!(-11.0);
                segment["loudness_max"] = json!(-10.5);
            }
        }
        let notes = read(&solo).notes;
        let names: Vec<u8> = notes.iter().map(|note| note.1).collect();
        assert_eq!(names, [4, 7, 11, 7].repeat(4));
        assert!(notes.iter().all(|note| note.2 > 70 && note.0 % 500 <= 500));

        // A drum has all notes at once.
        let mut noise = song(&[part(6, -8.0)]);
        for segment in noise["segments"].as_array_mut().unwrap() {
            segment["pitches"] = json!(vec![0.8; 12]);
        }
        assert_eq!(read(&noise).notes, []);
    }

    #[test]
    fn what_is_missing_leaves_the_rest_alone() {
        let whole = song(&[part(15, -5.0), quiet(8, -14.0), part(20, -4.0)]);
        for (missing, still_there) in [
            ("sections", true),
            ("tatums", true),
            // Then only half seconds are compared, and the drums have no place in a bar.
            ("beats", false),
        ] {
            let mut song = whole.clone();
            song.as_object_mut().unwrap().remove(missing);
            let mood = read(&song);
            assert_eq!(!mood.beats_ms.is_empty(), still_there, "{missing}");
            assert!(
                !mood.energy.is_empty() && !mood.chords.is_empty(),
                "{missing}"
            );
            let drop = mood
                .drops
                .iter()
                .find(|drop| drop.at_ms.abs_diff(46_000) < 600);
            assert!(drop.is_some(), "{missing}: {:?}", mood.drops);
        }
        let mut deaf = whole;
        for segment in deaf["segments"].as_array_mut().unwrap() {
            segment.as_object_mut().unwrap().remove("pitches");
            segment.as_object_mut().unwrap().remove("timbre");
        }
        let mood = read(&deaf);
        assert!(mood.notes.is_empty() && mood.chords.is_empty() && !mood.kicks.is_empty());
        assert_eq!(read(&json!({})), TrackMood::unknown(URI));
        assert!(parse_analysis(URI, b"nope", MoodKind::Warm).is_err());
    }

    #[test]
    fn silent_or_broken_songs_are_unknown() {
        assert_eq!(read(&song(&[part(15, -70.0)])), TrackMood::unknown(URI));
        for (duration, segments) in [
            (
                12.0,
                json!([{"start": 2.0, "duration": -1.0}, {"start": 24.0, "duration": 1.0}]),
            ),
            (
                -3.0,
                json!([{"start": 0.0, "duration": 1.0, "loudness_max": -4.0}]),
            ),
            (
                1e15,
                json!([{"start": 0.0, "duration": 1.0, "loudness_max": -4.0}]),
            ),
        ] {
            let broken = json!({ "track": { "duration": duration }, "segments": segments });
            assert_eq!(read(&broken), TrackMood::unknown(URI));
        }
        // One endless sound, in a song of 12 seconds.
        let long = json!({
            "track": { "duration": 12.0 },
            "segments": [{ "duration": 1e15, "loudness_max": -4.0, "loudness_start": -8.0 }],
        });
        assert_eq!(read(&long).energy.len(), 12_000 / ENERGY_STEP_MS as usize);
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
    /// from Spotify. They are not in the repository, because they are not ours. With
    /// `BSIDE_MOOD_DIR` what was found is written there, to look at or to show on a page.
    #[test]
    #[ignore = "needs answers saved from Spotify"]
    fn real_songs() {
        let dir = std::env::var("BSIDE_ANALYSIS_DIR").expect("BSIDE_ANALYSIS_DIR");
        let out = std::env::var("BSIDE_MOOD_DIR").ok();
        let mut files: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|f| f.unwrap().path())
            .filter(|path| path.extension().is_some_and(|kind| kind == "json"))
            .collect();
        files.sort();
        for file in files {
            let started = std::time::Instant::now();
            let bytes = std::fs::read(&file).unwrap();
            let mood = parse_analysis(URI, &bytes, MoodKind::Soft).unwrap();
            let name = file.file_stem().unwrap().display().to_string();
            let json = serde_json::to_vec(&mood).unwrap();
            println!(
                "{name}: {} beats, {} kicks, {} snares, {} notes, {} chords, {} KB, {:?}",
                mood.beats_ms.len(),
                mood.kicks.len(),
                mood.snares.len(),
                mood.notes.len(),
                mood.chords.len(),
                json.len() / 1024,
                started.elapsed(),
            );
            for drop in &mood.drops {
                println!(
                    "  {:>7.2} from {:>7.2} power {}",
                    drop.at_ms as f32 / 1000.0,
                    drop.quiet_from_ms as f32 / 1000.0,
                    drop.power
                );
            }
            if let Some(out) = &out {
                std::fs::write(format!("{out}/{name}.json"), json).unwrap();
            }
        }
    }
}
